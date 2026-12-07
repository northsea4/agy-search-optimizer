export const BOOLEAN_SETTING_KEYS = [
  'enabled',
  'shortcutsEnabled',
  'shortcutAltArrows',
  'shortcutAltNumbers',
  'shortcutTab',
  'showShortcutHints',
] as const;

export type BooleanSettingKey = (typeof BOOLEAN_SETTING_KEYS)[number];

export type SearchOptimizerSettings = Readonly<Record<BooleanSettingKey, boolean>>;

export type SettingsPatch = Partial<Record<BooleanSettingKey, boolean>>;

export const DEFAULT_SETTINGS: SearchOptimizerSettings = Object.freeze({
  enabled: true,
  shortcutsEnabled: true,
  shortcutAltArrows: true,
  shortcutAltNumbers: true,
  shortcutTab: true,
  showShortcutHints: true,
});

export interface SettingsStore {
  readonly filePath: string;
  get(): SearchOptimizerSettings;
  getLoadError(): string | null;
  set(patch: unknown): Promise<SearchOptimizerSettings>;
  onChange(listener: (settings: SearchOptimizerSettings) => void): () => void;
}

export interface CdpHostStatus {
  readonly ok: boolean;
  readonly portFile: string;
  readonly port: number | null;
  readonly attachedTargets: number;
  readonly lastError: string | null;
  readonly settings: SearchOptimizerSettings;
  readonly settingsFile: string;
  readonly settingsLoadError: string | null;
}

export interface ClientBootPayload {
  readonly origin: string;
  readonly hash: string;
  readonly platform: string;
  readonly settings: SearchOptimizerSettings;
}

export interface ShortcutKeyEventLike {
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly key: string;
  readonly code?: string;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
}
