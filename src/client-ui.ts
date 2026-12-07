import {
  BOOLEAN_SETTING_KEYS,
  type BooleanSettingKey,
  DEFAULT_SETTINGS,
  type ClientBootPayload,
  type SearchOptimizerSettings,
  type ShortcutKeyEventLike,
} from './types.js';

declare const __AGY_SEARCH_OPTIMIZER_BOOT__: ClientBootPayload | undefined;

type Locale = 'zh-CN' | 'zh-TW' | 'en';

interface FiberNodeLike {
  return?: FiberNodeLike | null;
  child?: FiberNodeLike | null;
  sibling?: FiberNodeLike | null;
  memoizedProps?: Record<string, unknown> | null;
}

interface PrefixController {
  readonly currentMode: string;
  readonly modes: string[];
  readonly onValueChange: (value: string) => void;
}

interface ClientRuntimeApi {
  readonly hash: string;
  active: boolean;
  getSettings(): SearchOptimizerSettings;
  updateSettings(next: unknown): SearchOptimizerSettings;
  resolveShortcutTarget(
    event: ShortcutKeyEventLike,
    modes: readonly string[],
    currentMode: string,
    overrideSettings?: SearchOptimizerSettings,
  ): string | null;
  dispose(): void;
}

interface WindowWithOptimizer {
  __agySearchOptimizer?: ClientRuntimeApi;
  __agyInitialSettings?: { language?: string };
}

const FASTPICK_SELECTOR = '[data-testid="fastpick"]';
const TRIGGER_SELECTOR = '[data-testid="fastpick-prefix-trigger"]';
const INPUT_SELECTOR = '[data-testid="fastpick-input"]';
const OPTION_TESTID_PREFIX = 'fastpick-prefix-option-';
const BAR_ATTR = 'data-agy-search-optimizer-bar';
const ACTIVE_ATTR = 'data-agy-search-optimizer-active';
const STYLE_ID = 'agy-search-optimizer-style';

const DEFAULT_MODES: readonly string[] = ['Commands', 'Files', 'Conversations', 'Projects'];

const LABELS: Record<Exclude<Locale, 'en'>, Record<string, string>> = {
  'zh-CN': {
    Commands: '命令',
    Files: '文件',
    Conversations: '对话',
    Projects: '项目',
    'Code Search': '代码搜索',
  },
  'zh-TW': {
    Commands: '命令',
    Files: '檔案',
    Conversations: '對話',
    Projects: '專案',
    'Code Search': '程式碼搜尋',
  },
};

const CSS_TEXT = `
[data-testid="fastpick"][${ACTIVE_ATTR}="1"] [data-testid="fastpick-prefix-trigger"] {
  display: none !important;
}
[data-testid="fastpick"][${ACTIVE_ATTR}="1"] [data-testid="fastpick-input"] {
  padding-left: 10px !important;
}
[${BAR_ATTR}="1"] {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--border, rgba(128, 128, 128, 0.22));
  user-select: none;
  font-size: 12px;
  line-height: 1;
}
.agy-so-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  min-width: 0;
}
.agy-so-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 9px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--muted-foreground, inherit);
  font: inherit;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}
.agy-so-tab:hover {
  color: var(--foreground, inherit);
  background: var(--secondary, rgba(128, 128, 128, 0.14));
}
.agy-so-tab[aria-selected="true"] {
  color: var(--foreground, inherit);
  background: var(--secondary, rgba(128, 128, 128, 0.22));
  border-color: var(--border, rgba(128, 128, 128, 0.28));
  font-weight: 600;
}
.agy-so-num {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 15px;
  height: 15px;
  padding: 0 3px;
  border-radius: 4px;
  font-size: 10px;
  line-height: 1;
  opacity: 0.72;
  background: var(--border, rgba(128, 128, 128, 0.18));
}
.agy-so-tab[aria-selected="true"] .agy-so-num {
  opacity: 0.92;
}
.agy-so-hint {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--muted-foreground, inherit);
  opacity: 0.72;
  white-space: nowrap;
}
@media (max-width: 520px) {
  .agy-so-hint {
    display: none;
  }
}
`;

function normalizeSettings(raw: unknown): SearchOptimizerSettings {
  const next: Record<BooleanSettingKey, boolean> = { ...DEFAULT_SETTINGS };
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    for (const key of BOOLEAN_SETTING_KEYS) {
      if (typeof obj[key] === 'boolean') {
        next[key] = obj[key];
      }
    }
  }
  return Object.freeze(next);
}

function getReactFiber(el: Element | null): FiberNodeLike | null {
  if (!el || typeof el !== 'object') {
    return null;
  }
  const record = el as unknown as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key.startsWith('__reactFiber$') || key.startsWith('__reactInternalInstance$')) {
      const value = record[key];
      if (value && typeof value === 'object') {
        return value as FiberNodeLike;
      }
    }
  }
  return null;
}

function collectOptionValuesFromChildren(
  children: unknown,
  out: string[],
  seen: Set<string>,
  state: { visited: number },
  depth = 0,
): void {
  if (depth > 10 || state.visited > 300 || children == null) {
    return;
  }
  state.visited += 1;

  if (Array.isArray(children)) {
    for (const item of children) {
      collectOptionValuesFromChildren(item, out, seen, state, depth + 1);
    }
    return;
  }

  if (typeof children !== 'object') {
    return;
  }

  const node = children as { props?: Record<string, unknown> };
  const props = node.props;
  if (!props || typeof props !== 'object') {
    return;
  }

  const testId = props['data-testid'];
  const value = props.value;
  if (
    typeof testId === 'string' &&
    testId.startsWith(OPTION_TESTID_PREFIX) &&
    typeof value === 'string' &&
    value.length > 0 &&
    !seen.has(value)
  ) {
    seen.add(value);
    out.push(value);
  }

  if (props.children !== undefined) {
    collectOptionValuesFromChildren(props.children, out, seen, state, depth + 1);
  }
}

function collectOptionValuesFromFiberSubtree(
  rootFiber: FiberNodeLike | null | undefined,
  out: string[],
  seen: Set<string>,
): void {
  if (!rootFiber?.child) {
    return;
  }

  const stack: Array<{ fiber: FiberNodeLike; depth: number }> = [
    { fiber: rootFiber.child, depth: 0 },
  ];
  let visited = 0;

  while (stack.length > 0 && visited < 400) {
    const current = stack.pop();
    if (!current) {
      break;
    }
    visited += 1;

    const { fiber, depth } = current;
    const props = fiber.memoizedProps;
    if (props && typeof props === 'object') {
      const testId = props['data-testid'];
      const value = props.value;
      if (
        typeof testId === 'string' &&
        testId.startsWith(OPTION_TESTID_PREFIX) &&
        typeof value === 'string' &&
        value.length > 0 &&
        !seen.has(value)
      ) {
        seen.add(value);
        out.push(value);
      }
    }

    if (fiber.sibling) {
      stack.push({ fiber: fiber.sibling, depth });
    }
    if (fiber.child && depth < 12) {
      stack.push({ fiber: fiber.child, depth: depth + 1 });
    }
  }
}

function findPrefixController(fastpickEl: Element | null): PrefixController | null {
  if (!fastpickEl) {
    return null;
  }
  const trigger = fastpickEl.querySelector(TRIGGER_SELECTOR);
  let fiber = getReactFiber(trigger);
  let steps = 0;

  while (fiber && steps < 30) {
    const props = fiber.memoizedProps;
    if (
      props &&
      typeof props.onValueChange === 'function' &&
      typeof props.value === 'string' &&
      props.value.length > 0
    ) {
      const modes: string[] = [];
      const seen = new Set<string>();

      collectOptionValuesFromChildren(props.children, modes, seen, { visited: 0 }, 0);
      if (modes.length === 0) {
        collectOptionValuesFromFiberSubtree(fiber, modes, seen);
      }
      if (modes.length === 0) {
        for (const fallbackMode of DEFAULT_MODES) {
          modes.push(fallbackMode);
          seen.add(fallbackMode);
        }
      }
      if (!seen.has(props.value)) {
        modes.push(props.value);
      }

      return {
        currentMode: props.value,
        modes,
        onValueChange: props.onValueChange as (value: string) => void,
      };
    }
    fiber = fiber.return ?? null;
    steps += 1;
  }

  return null;
}

function parseLocaleTag(raw: string | null | undefined): Locale | null {
  if (!raw || typeof raw !== 'string') {
    return null;
  }
  const lower = raw.trim().toLowerCase();
  if (!lower) {
    return null;
  }
  if (
    lower.includes('zh-hant') ||
    lower.includes('zh-tw') ||
    lower.includes('zh-hk') ||
    lower.includes('zh-mo')
  ) {
    return 'zh-TW';
  }
  if (lower.startsWith('zh')) {
    return 'zh-CN';
  }
  if (lower.startsWith('en')) {
    return 'en';
  }
  return null;
}

function detectLocale(trigger: Element | null): Locale {
  const host = globalThis as unknown as WindowWithOptimizer;
  const fromGlobal = parseLocaleTag(host.__agyInitialSettings?.language);
  if (fromGlobal) {
    return fromGlobal;
  }

  try {
    const stored = globalThis.localStorage?.getItem('agy-powertools-language');
    const fromStorage = parseLocaleTag(stored);
    if (fromStorage) {
      return fromStorage;
    }
  } catch {
    // Ignore restricted storage access.
  }

  const fromDoc = parseLocaleTag(document.documentElement?.lang);
  if (fromDoc) {
    return fromDoc;
  }

  const triggerText = trigger?.textContent ?? '';
  if (/[檔話專碼尋]/.test(triggerText)) {
    return 'zh-TW';
  }
  if (/[\u4e00-\u9fff]/.test(triggerText)) {
    return 'zh-CN';
  }

  return 'en';
}

function formatModeLabel(mode: string, locale: Locale): string {
  if (locale === 'en') {
    return mode;
  }
  return LABELS[locale][mode] ?? mode;
}

function buildHintText(
  settings: SearchOptimizerSettings,
  isMac: boolean,
  modeCount: number,
): string {
  if (!settings.shortcutsEnabled || !settings.showShortcutHints) {
    return '';
  }
  const mod = isMac ? '⌥' : 'Alt+';
  const parts: string[] = [];
  if (settings.shortcutAltArrows) {
    parts.push(`${mod}←/→`);
  }
  if (settings.shortcutAltNumbers && modeCount >= 2) {
    const maxDigit = Math.min(modeCount, 9);
    parts.push(`${mod}1-${maxDigit}`);
  }
  if (settings.shortcutTab) {
    parts.push('Tab');
  }
  return parts.join(' · ');
}

function isAltDigitShortcut(
  event: ShortcutKeyEventLike,
  settings: SearchOptimizerSettings,
): boolean {
  if (!settings.enabled || !settings.shortcutsEnabled || !settings.shortcutAltNumbers) {
    return false;
  }
  if (event.isComposing || event.keyCode === 229) {
    return false;
  }
  return (
    event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    /^Digit[1-9]$/.test(event.code ?? '')
  );
}

function resolveShortcutTarget(
  event: ShortcutKeyEventLike,
  modes: readonly string[],
  currentMode: string,
  settings: SearchOptimizerSettings,
): string | null {
  if (!settings.enabled || !settings.shortcutsEnabled || modes.length < 2) {
    return null;
  }
  if (event.isComposing || event.keyCode === 229) {
    return null;
  }

  const currentIndex = Math.max(0, modes.indexOf(currentMode));

  if (
    settings.shortcutAltArrows &&
    event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey
  ) {
    if (event.key === 'ArrowLeft') {
      return modes[(currentIndex - 1 + modes.length) % modes.length] ?? null;
    }
    if (event.key === 'ArrowRight') {
      return modes[(currentIndex + 1) % modes.length] ?? null;
    }
  }

  if (
    settings.shortcutAltNumbers &&
    event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey
  ) {
    const match = /^Digit([1-9])$/.exec(event.code ?? '');
    if (match?.[1]) {
      const idx = Number.parseInt(match[1], 10) - 1;
      if (idx >= 0 && idx < modes.length) {
        return modes[idx] ?? null;
      }
    }
  }

  if (settings.shortcutTab && !event.altKey && !event.ctrlKey && !event.metaKey) {
    if (event.key === 'Tab') {
      const delta = event.shiftKey ? -1 : 1;
      return modes[(currentIndex + delta + modes.length) % modes.length] ?? null;
    }
  }

  return null;
}

function isFastPickInteractive(fastpickEl: Element | null): fastpickEl is HTMLElement {
  if (!fastpickEl) {
    return false;
  }
  const el = fastpickEl as HTMLElement;
  if (el.isConnected === false || el.hidden === true) {
    return false;
  }

  if (typeof globalThis.getComputedStyle === 'function') {
    try {
      const style = globalThis.getComputedStyle(el);
      if (style && (style.display === 'none' || style.visibility === 'hidden')) {
        return false;
      }
    } catch {
      // Ignore synthetic DOM environments without full computed style support.
    }
  }

  const checkVisibility = (
    el as unknown as { checkVisibility?: (opts?: { checkVisibilityCSS?: boolean }) => boolean }
  ).checkVisibility;
  if (typeof checkVisibility === 'function') {
    try {
      if (!checkVisibility.call(el, { checkVisibilityCSS: true })) {
        return false;
      }
    } catch {
      // Ignore unsupported checkVisibility options in older Chromium builds.
    }
  } else if (typeof el.getClientRects === 'function') {
    try {
      if (el.getClientRects().length === 0) {
        return false;
      }
    } catch {
      // Ignore synthetic DOM environments.
    }
  }

  const active = document.activeElement;
  if (
    active &&
    active !== document.body &&
    active !== document.documentElement &&
    typeof el.contains === 'function' &&
    !el.contains(active)
  ) {
    return false;
  }

  return true;
}

function boot(): void {
  const payload =
    typeof __AGY_SEARCH_OPTIMIZER_BOOT__ !== 'undefined'
      ? __AGY_SEARCH_OPTIMIZER_BOOT__
      : undefined;

  const hash = payload?.hash ?? 'dev';
  const platform =
    payload?.platform ??
    (typeof navigator !== 'undefined' ? navigator.platform || navigator.userAgent : '');
  const isMac = /mac|darwin/i.test(platform);

  const host = globalThis as unknown as WindowWithOptimizer;
  const existing = host.__agySearchOptimizer;
  if (existing && existing.hash === hash && existing.active) {
    if (payload?.settings) {
      existing.updateSettings(payload.settings);
    }
    return;
  }
  if (existing) {
    try {
      existing.dispose();
    } catch {
      // Ignore teardown errors from previous runtime version.
    }
  }

  let settings = normalizeSettings(payload?.settings);
  let disposed = false;
  let observer: MutationObserver | null = null;
  let startTimerId: ReturnType<typeof setTimeout> | null = null;
  let focusRafId: number | null = null;
  let syncQueued = false;

  function ensureStyle(): void {
    if (!document.head) {
      return;
    }
    let styleEl = document.getElementById(STYLE_ID);
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = STYLE_ID;
      styleEl.textContent = CSS_TEXT;
      document.head.appendChild(styleEl);
    }
  }

  function removeStyle(): void {
    document.getElementById(STYLE_ID)?.remove();
  }

  function removeBarFrom(fastpickEl: Element): void {
    fastpickEl.removeAttribute(ACTIVE_ATTR);
    const bar = fastpickEl.querySelector(`:scope > [${BAR_ATTR}="1"]`);
    if (bar && bar.parentNode === fastpickEl) {
      bar.remove();
    }
  }

  function removeAllBars(): void {
    for (const el of document.querySelectorAll(FASTPICK_SELECTOR)) {
      removeBarFrom(el);
    }
    for (const orphan of document.querySelectorAll(`[${BAR_ATTR}="1"]`)) {
      orphan.remove();
    }
  }

  function restoreInputFocus(fastpickEl: Element): void {
    if (typeof globalThis.requestAnimationFrame !== 'function') {
      const input =
        (fastpickEl.querySelector(INPUT_SELECTOR) as HTMLElement | null) ??
        (document.querySelector(INPUT_SELECTOR) as HTMLElement | null);
      if (input && typeof input.focus === 'function') {
        input.focus({ preventScroll: true });
      }
      return;
    }

    if (focusRafId !== null && typeof globalThis.cancelAnimationFrame === 'function') {
      globalThis.cancelAnimationFrame(focusRafId);
    }
    focusRafId = globalThis.requestAnimationFrame(() => {
      focusRafId = null;
      if (disposed) {
        return;
      }
      if (typeof document.hasFocus === 'function' && !document.hasFocus()) {
        return;
      }
      const input =
        (fastpickEl.isConnected !== false
          ? (fastpickEl.querySelector(INPUT_SELECTOR) as HTMLElement | null)
          : null) ?? (document.querySelector(INPUT_SELECTOR) as HTMLElement | null);
      if (input && typeof input.focus === 'function') {
        input.focus({ preventScroll: true });
      }
    });
  }

  function switchMode(
    fastpickEl: Element,
    controller: PrefixController,
    nextMode: string,
  ): boolean {
    if (!nextMode || nextMode === controller.currentMode) {
      return false;
    }
    controller.onValueChange(nextMode);
    restoreInputFocus(fastpickEl);
    scheduleSync();
    return true;
  }

  function renderBar(fastpickEl: Element, controller: PrefixController): void {
    const trigger = fastpickEl.querySelector(TRIGGER_SELECTOR);
    const locale = detectLocale(trigger);
    const showNums =
      settings.shortcutsEnabled && settings.shortcutAltNumbers && settings.showShortcutHints;
    const hintText = buildHintText(settings, isMac, controller.modes.length);
    const sig = `${controller.currentMode}|${controller.modes.join(',')}|${locale}|${showNums ? '1' : '0'}|${hintText}`;

    let bar = fastpickEl.querySelector(`:scope > [${BAR_ATTR}="1"]`) as HTMLElement | null;
    if (!bar) {
      bar = document.createElement('div');
      bar.setAttribute(BAR_ATTR, '1');
      bar.setAttribute('role', 'tablist');
      bar.addEventListener('mousedown', (event) => {
        event.preventDefault();
      });
      fastpickEl.insertBefore(bar, fastpickEl.firstChild);
    }

    fastpickEl.setAttribute(ACTIVE_ATTR, '1');

    if (bar.dataset?.agySoSig === sig) {
      return;
    }

    if (bar.dataset) {
      bar.dataset.agySoSig = sig;
    }

    while (bar.firstChild) {
      bar.removeChild(bar.firstChild);
    }

    const tabsWrap = document.createElement('div');
    tabsWrap.className = 'agy-so-tabs';

    controller.modes.forEach((mode, index) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'agy-so-tab';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('tabindex', '-1');
      btn.setAttribute('data-mode', mode);
      btn.setAttribute('aria-selected', mode === controller.currentMode ? 'true' : 'false');

      if (showNums && index < 9) {
        const num = document.createElement('span');
        num.className = 'agy-so-num';
        num.textContent = String(index + 1);
        btn.appendChild(num);
      }

      const label = document.createElement('span');
      label.textContent = formatModeLabel(mode, locale);
      btn.appendChild(label);

      btn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const latest = findPrefixController(fastpickEl);
        if (latest) {
          switchMode(fastpickEl, latest, mode);
        }
      });

      tabsWrap.appendChild(btn);
    });

    bar.appendChild(tabsWrap);

    if (hintText) {
      const hint = document.createElement('span');
      hint.className = 'agy-so-hint';
      hint.textContent = hintText;
      bar.appendChild(hint);
    }
  }

  function syncFastPick(): void {
    if (disposed) {
      return;
    }
    if (!settings.enabled) {
      removeAllBars();
      removeStyle();
      return;
    }

    const fastpickEl = document.querySelector(FASTPICK_SELECTOR);
    if (!fastpickEl) {
      return;
    }

    const controller = findPrefixController(fastpickEl);
    if (!controller) {
      // Safe fallback: never hide native dropdown when React Fiber controller cannot be located.
      removeBarFrom(fastpickEl);
      return;
    }

    ensureStyle();
    renderBar(fastpickEl, controller);
  }

  function scheduleSync(): void {
    if (disposed || syncQueued) {
      return;
    }
    syncQueued = true;
    const flush = (): void => {
      syncQueued = false;
      syncFastPick();
    };
    if (typeof globalThis.queueMicrotask === 'function') {
      globalThis.queueMicrotask(flush);
    } else {
      Promise.resolve().then(flush);
    }
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (disposed || !settings.enabled || !settings.shortcutsEnabled) {
      return;
    }
    const fastpickEl = document.querySelector(FASTPICK_SELECTOR);
    if (!isFastPickInteractive(fastpickEl)) {
      return;
    }
    const controller = findPrefixController(fastpickEl);
    if (!controller) {
      return;
    }

    const targetMode = resolveShortcutTarget(
      event,
      controller.modes,
      controller.currentMode,
      settings,
    );
    if (!targetMode) {
      if (isAltDigitShortcut(event, settings)) {
        // Swallow unmapped Option/Alt+Digit (e.g. Option+5 with 4 modes) so macOS does not insert symbols like ∞.
        event.preventDefault();
        if (typeof event.stopImmediatePropagation === 'function') {
          event.stopImmediatePropagation();
        }
        event.stopPropagation();
      }
      return;
    }

    event.preventDefault();
    if (typeof event.stopImmediatePropagation === 'function') {
      event.stopImmediatePropagation();
    }
    event.stopPropagation();
    switchMode(fastpickEl, controller, targetMode);
  }

  function start(): void {
    if (disposed) {
      return;
    }
    if (!document.body || !document.head) {
      startTimerId = setTimeout(start, 100);
      return;
    }
    startTimerId = null;

    globalThis.addEventListener('keydown', onKeyDown, true);

    if (typeof MutationObserver === 'function') {
      observer = new MutationObserver(() => {
        if (disposed || !settings.enabled) {
          return;
        }
        if (document.querySelector(FASTPICK_SELECTOR)) {
          scheduleSync();
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
    }

    syncFastPick();
  }

  const api: ClientRuntimeApi = {
    hash,
    active: true,
    getSettings(): SearchOptimizerSettings {
      return settings;
    },
    updateSettings(next: unknown): SearchOptimizerSettings {
      settings = normalizeSettings(next);
      syncFastPick();
      return settings;
    },
    resolveShortcutTarget(
      event: ShortcutKeyEventLike,
      modes: readonly string[],
      currentMode: string,
      overrideSettings?: SearchOptimizerSettings,
    ): string | null {
      return resolveShortcutTarget(event, modes, currentMode, overrideSettings ?? settings);
    },
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      api.active = false;
      if (startTimerId !== null) {
        clearTimeout(startTimerId);
        startTimerId = null;
      }
      if (focusRafId !== null && typeof globalThis.cancelAnimationFrame === 'function') {
        globalThis.cancelAnimationFrame(focusRafId);
        focusRafId = null;
      }
      globalThis.removeEventListener('keydown', onKeyDown, true);
      observer?.disconnect();
      observer = null;
      removeAllBars();
      removeStyle();
    },
  };

  host.__agySearchOptimizer = api;
  start();
}

boot();
