import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  createSettingsStore,
  SettingsCorruptionError,
  SettingsValidationError,
} from '../src/settings.js';
import { DEFAULT_SETTINGS } from '../src/types.js';

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'agy-so-settings-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('settings store', () => {
  it('loads defaults when file does not exist and persists updates atomically', async () => {
    await withTempDir(async (dir) => {
      const store = await createSettingsStore({ dataDir: dir });
      assert.deepEqual(store.get(), DEFAULT_SETTINGS);
      assert.equal(store.getLoadError(), null);

      const events: boolean[] = [];
      const unsub = store.onChange((next) => {
        events.push(next.shortcutTab);
      });

      const saved = await store.set({ shortcutTab: false });
      assert.equal(saved.shortcutTab, false);
      assert.equal(saved.enabled, true);
      assert.deepEqual(events, [false]);

      // Setting the same value again should not re-fire onChange.
      await store.set({ shortcutTab: false });
      assert.deepEqual(events, [false]);

      unsub();
      await store.set({ shortcutTab: true });
      assert.deepEqual(events, [false]);

      const reloaded = await createSettingsStore({ dataDir: dir });
      assert.equal(reloaded.get().shortcutTab, true);
    });
  });

  it('merges and preserves unknown fields on disk across edits', async () => {
    await withTempDir(async (dir) => {
      const filePath = join(dir, 'settings.json');
      await writeFile(
        filePath,
        JSON.stringify({
          enabled: false,
          customFutureFlag: 'keep-me',
          nestedExtra: { a: 1 },
        }),
        'utf8',
      );

      const store = await createSettingsStore({ filePath });
      assert.equal(store.get().enabled, false);
      assert.equal(store.get().shortcutAltNumbers, true);

      // Simulate another tool modifying an existing unknown field AND adding a new one on disk.
      await writeFile(
        filePath,
        JSON.stringify({
          enabled: false,
          customFutureFlag: 'updated-externally',
          nestedExtra: { a: 2 },
          addedExternally: 42,
        }),
        'utf8',
      );

      await store.set({ shortcutAltArrows: false });
      const raw = JSON.parse(await readFile(filePath, 'utf8')) as Record<string, unknown>;
      assert.equal(raw.enabled, false);
      assert.equal(raw.shortcutAltArrows, false);
      assert.equal(raw.customFutureFlag, 'updated-externally');
      assert.deepEqual(raw.nestedExtra, { a: 2 });
      assert.equal(raw.addedExternally, 42);
    });
  });

  it('serializes concurrent set() calls without losing either update', async () => {
    await withTempDir(async (dir) => {
      const store = await createSettingsStore({ dataDir: dir });
      await Promise.all([
        store.set({ shortcutTab: false }),
        store.set({ shortcutAltNumbers: false }),
        store.set({ showShortcutHints: false }),
      ]);

      const state = store.get();
      assert.equal(state.shortcutTab, false);
      assert.equal(state.shortcutAltNumbers, false);
      assert.equal(state.showShortcutHints, false);

      const disk = JSON.parse(await readFile(store.filePath, 'utf8')) as Record<string, unknown>;
      assert.equal(disk.shortcutTab, false);
      assert.equal(disk.shortcutAltNumbers, false);
      assert.equal(disk.showShortcutHints, false);
    });
  });

  it('rejects invalid patches with SettingsValidationError', async () => {
    await withTempDir(async (dir) => {
      const store = await createSettingsStore({ dataDir: dir });
      await assert.rejects(() => store.set(null), SettingsValidationError);
      await assert.rejects(() => store.set([]), SettingsValidationError);
      await assert.rejects(() => store.set({}), SettingsValidationError);
      await assert.rejects(() => store.set({ unknownKey: true }), SettingsValidationError);
      await assert.rejects(() => store.set({ enabled: 'yes' }), SettingsValidationError);
    });
  });

  it('protects corrupted JSON files from being overwritten at startup or mid-run', async () => {
    await withTempDir(async (dir) => {
      const badJsonPath = join(dir, 'corrupt.json');
      const badText = '{ not valid json';
      await writeFile(badJsonPath, badText, 'utf8');

      const store = await createSettingsStore({ filePath: badJsonPath });
      assert.ok(store.getLoadError());
      assert.deepEqual(store.get(), DEFAULT_SETTINGS);
      await assert.rejects(() => store.set({ enabled: false }), SettingsCorruptionError);
      assert.equal(await readFile(badJsonPath, 'utf8'), badText);

      // Non-object JSON roots must also be protected.
      const arrayPath = join(dir, 'array.json');
      await writeFile(arrayPath, '[1, 2, 3]', 'utf8');
      const arrStore = await createSettingsStore({ filePath: arrayPath });
      assert.ok(arrStore.getLoadError());
      await assert.rejects(() => arrStore.set({ enabled: false }), SettingsCorruptionError);
      assert.equal(await readFile(arrayPath, 'utf8'), '[1, 2, 3]');

      // File corrupted after initial clean startup must also block overwrite.
      const healthyPath = join(dir, 'later-corrupt.json');
      const liveStore = await createSettingsStore({ filePath: healthyPath });
      await liveStore.set({ enabled: true });
      await writeFile(healthyPath, 'corrupted-later', 'utf8');
      await assert.rejects(() => liveStore.set({ enabled: false }), SettingsCorruptionError);
      assert.ok(liveStore.getLoadError());
      assert.equal(await readFile(healthyPath, 'utf8'), 'corrupted-later');
    });
  });
});
