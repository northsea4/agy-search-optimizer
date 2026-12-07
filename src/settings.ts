import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  BOOLEAN_SETTING_KEYS,
  type BooleanSettingKey,
  DEFAULT_SETTINGS,
  type SearchOptimizerSettings,
  type SettingsPatch,
  type SettingsStore,
} from './types.js';

export const PLUGIN_ID = 'agy-search-optimizer';

const BOOLEAN_KEY_SET: ReadonlySet<string> = new Set(BOOLEAN_SETTING_KEYS);

export class SettingsValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SettingsValidationError';
  }
}

export class SettingsCorruptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SettingsCorruptionError';
  }
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function defaultDataDir(
  home: string = homedir(),
  env: NodeJS.ProcessEnv = process.env,
): string {
  const override = env.AGY_SEARCH_OPTIMIZER_DATA_DIR?.trim();
  if (override) {
    return override;
  }
  return join(home, '.gemini', 'antigravity', 'plugin_data', PLUGIN_ID);
}

export function extractBooleanSettings(raw: unknown): SearchOptimizerSettings {
  const next: Record<BooleanSettingKey, boolean> = { ...DEFAULT_SETTINGS };
  if (!isPlainObject(raw)) {
    return Object.freeze(next);
  }
  for (const key of BOOLEAN_SETTING_KEYS) {
    const value = raw[key];
    if (typeof value === 'boolean') {
      next[key] = value;
    }
  }
  return Object.freeze(next);
}

export function validateSettingsPatch(patch: unknown): SettingsPatch {
  if (!isPlainObject(patch)) {
    throw new SettingsValidationError('Settings patch must be a JSON object.');
  }

  const entries = Object.entries(patch);
  if (entries.length === 0) {
    throw new SettingsValidationError('Settings patch must contain at least one key.');
  }

  const validated: SettingsPatch = {};
  for (const [key, value] of entries) {
    if (!BOOLEAN_KEY_SET.has(key)) {
      throw new SettingsValidationError(`Unknown setting key: ${key}`);
    }
    if (typeof value !== 'boolean') {
      throw new SettingsValidationError(`Setting "${key}" must be a boolean.`);
    }
    validated[key as BooleanSettingKey] = value;
  }

  return validated;
}

export async function atomicWriteJson(
  filePath: string,
  data: Record<string, unknown>,
): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${randomUUID()}.tmp`;
  const serialized = `${JSON.stringify(data, null, 2)}\n`;
  try {
    await writeFile(tempPath, serialized, 'utf8');
    await rename(tempPath, filePath);
  } catch (error) {
    await unlink(tempPath).catch(() => {});
    throw error;
  }
}

interface DiskReadResult {
  readonly exists: boolean;
  readonly data: Record<string, unknown> | null;
  readonly error: string | null;
}

async function readSettingsFile(filePath: string): Promise<DiskReadResult> {
  let rawText: string;
  try {
    rawText = await readFile(filePath, 'utf8');
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    if (err?.code === 'ENOENT') {
      return { exists: false, data: null, error: null };
    }
    return {
      exists: true,
      data: null,
      error: `Failed to read settings file: ${err?.message ?? String(error)}`,
    };
  }

  try {
    const parsed: unknown = JSON.parse(rawText);
    if (!isPlainObject(parsed)) {
      return {
        exists: true,
        data: null,
        error: 'Settings file root must be a JSON object.',
      };
    }
    return { exists: true, data: parsed, error: null };
  } catch (error) {
    const err = error as Error;
    return {
      exists: true,
      data: null,
      error: `Settings file contains invalid JSON: ${err?.message ?? String(error)}`,
    };
  }
}

export interface SettingsStoreOptions {
  readonly dataDir?: string;
  readonly filePath?: string;
  readonly home?: string;
  readonly env?: NodeJS.ProcessEnv;
}

export async function createSettingsStore(
  options: SettingsStoreOptions = {},
): Promise<SettingsStore> {
  const filePath =
    options.filePath ??
    join(options.dataDir ?? defaultDataDir(options.home, options.env), 'settings.json');

  const initial = await readSettingsFile(filePath);
  let loadError: string | null = initial.error;
  let rawState: Record<string, unknown> = initial.data
    ? { ...DEFAULT_SETTINGS, ...initial.data }
    : { ...DEFAULT_SETTINGS };
  let currentSettings: SearchOptimizerSettings = extractBooleanSettings(rawState);

  const listeners = new Set<(settings: SearchOptimizerSettings) => void>();
  let writeQueue: Promise<void> = Promise.resolve();

  function notify(snapshot: SearchOptimizerSettings): void {
    for (const listener of listeners) {
      try {
        listener(snapshot);
      } catch {
        // Isolate subscriber failures so other listeners still receive updates.
      }
    }
  }

  return {
    filePath,
    get(): SearchOptimizerSettings {
      return currentSettings;
    },
    getLoadError(): string | null {
      return loadError;
    },
    async set(patch: unknown): Promise<SearchOptimizerSettings> {
      const validated = validateSettingsPatch(patch);

      const run = async (): Promise<SearchOptimizerSettings> => {
        if (loadError) {
          throw new SettingsCorruptionError(
            `Refusing to overwrite corrupted settings file (${loadError}). Fix or remove ${filePath} first.`,
          );
        }

        const disk = await readSettingsFile(filePath);
        if (disk.error) {
          loadError = disk.error;
          throw new SettingsCorruptionError(
            `Refusing to overwrite corrupted settings file (${disk.error}). Fix or remove ${filePath} first.`,
          );
        }

        const nextRaw: Record<string, unknown> = {
          ...(disk.data ?? {}),
          ...rawState,
          ...validated,
        };
        const nextSettings = extractBooleanSettings(nextRaw);

        const changed = BOOLEAN_SETTING_KEYS.some(
          (key) => nextSettings[key] !== currentSettings[key],
        );

        if (changed || !disk.exists) {
          await atomicWriteJson(filePath, nextRaw);
        }

        rawState = nextRaw;
        currentSettings = nextSettings;

        if (changed) {
          notify(currentSettings);
        }

        return currentSettings;
      };

      const task = writeQueue.then(run, run);
      writeQueue = task.then(
        () => undefined,
        () => undefined,
      );
      return task;
    },
    onChange(listener: (settings: SearchOptimizerSettings) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
