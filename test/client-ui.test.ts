import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { DEFAULT_SETTINGS, type SearchOptimizerSettings } from '../src/types.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLIENT_BUNDLE_PATH = resolve(__dirname, '..', 'dist', 'client-ui.js');

class MockElement {
  tagName: string;
  id = '';
  className = '';
  type = '';
  hidden = false;
  isConnected = true;
  textContent = '';
  parentNode: MockElement | null = null;
  children: MockElement[] = [];
  attrs = new Map<string, string>();
  dataset: Record<string, string> = {};
  listeners = new Map<string, Array<(event: MockEvent) => void>>();
  focused = false;
  [key: string]: unknown;

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  get firstChild(): MockElement | null {
    return this.children[0] ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
    if (name === 'id') {
      this.id = String(value);
    }
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  appendChild(child: MockElement): MockElement {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  insertBefore(child: MockElement, ref: MockElement | null): MockElement {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    if (!ref) {
      this.children.push(child);
      return child;
    }
    const idx = this.children.indexOf(ref);
    if (idx === -1) {
      this.children.push(child);
    } else {
      this.children.splice(idx, 0, child);
    }
    return child;
  }

  removeChild(child: MockElement): MockElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  remove(): void {
    this.parentNode?.removeChild(this);
  }

  contains(target: unknown): boolean {
    if (target === this) {
      return true;
    }
    return this.children.some((c) => c.contains(target));
  }

  addEventListener(type: string, fn: (event: MockEvent) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  dispatchEvent(event: MockEvent): void {
    for (const fn of this.listeners.get(event.type) ?? []) {
      fn(event);
    }
  }

  focus(): void {
    this.focused = true;
  }

  matchesSelector(selector: string): boolean {
    if (selector.startsWith('#')) {
      return this.id === selector.slice(1);
    }
    const attrEq = /^\[([^=\]]+)="([^"]*)"\]$/.exec(selector);
    if (attrEq?.[1]) {
      return this.getAttribute(attrEq[1]) === attrEq[2];
    }
    return false;
  }

  querySelectorAll(selector: string): MockElement[] {
    const scopeMatch = /^:scope\s*>\s*(.+)$/.exec(selector);
    if (scopeMatch?.[1]) {
      const inner = scopeMatch[1].trim();
      return this.children.filter((c) => c.matchesSelector(inner));
    }
    const results: MockElement[] = [];
    const walk = (node: MockElement): void => {
      for (const child of node.children) {
        if (child.matchesSelector(selector)) {
          results.push(child);
        }
        walk(child);
      }
    };
    walk(this);
    return results;
  }

  querySelector(selector: string): MockElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

interface MockEvent {
  type: string;
  key?: string;
  code?: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  defaultPrevented: boolean;
  stopped: boolean;
  immediateStopped: boolean;
  preventDefault(): void;
  stopPropagation(): void;
  stopImmediatePropagation(): void;
}

function createEvent(type: string, init: Partial<MockEvent> = {}): MockEvent {
  const evt: MockEvent = {
    type,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    isComposing: false,
    keyCode: 0,
    defaultPrevented: false,
    stopped: false,
    immediateStopped: false,
    preventDefault() {
      evt.defaultPrevented = true;
    },
    stopPropagation() {
      evt.stopped = true;
    },
    stopImmediatePropagation() {
      evt.immediateStopped = true;
    },
    ...init,
  };
  return evt;
}

interface ClientApiHandle {
  hash: string;
  active: boolean;
  getSettings(): SearchOptimizerSettings;
  updateSettings(next: unknown): SearchOptimizerSettings;
  dispose(): void;
}

async function createClientHarness(
  options: {
    locale?: string;
    platform?: string;
    modes?: string[];
    currentMode?: string;
    useFiberSubtreeOptions?: boolean;
    omitFiber?: boolean;
    settings?: Partial<SearchOptimizerSettings>;
  } = {},
) {
  const code = await readFile(CLIENT_BUNDLE_PATH, 'utf8');
  const head = new MockElement('head');
  const body = new MockElement('body');
  const documentElement = new MockElement('html');
  documentElement.lang = options.locale ?? 'zh-CN';
  documentElement.appendChild(head);
  documentElement.appendChild(body);

  const fastpick = new MockElement('div');
  fastpick.setAttribute('data-testid', 'fastpick');
  const trigger = new MockElement('button');
  trigger.setAttribute('data-testid', 'fastpick-prefix-trigger');
  const input = new MockElement('input');
  input.setAttribute('data-testid', 'fastpick-input');
  fastpick.appendChild(trigger);
  fastpick.appendChild(input);
  body.appendChild(fastpick);

  const externalInput = new MockElement('input');
  body.appendChild(externalInput);

  const modes = options.modes ?? ['Commands', 'Files', 'Conversations', 'Projects', 'Code Search'];
  let currentMode = options.currentMode ?? 'Commands';
  const switchedModes: string[] = [];

  if (!options.omitFiber) {
    const optionElements = modes.map((mode) => ({
      props: {
        'data-testid': `fastpick-prefix-option-${mode.toLowerCase()}`,
        value: mode,
      },
    }));

    const buildFiberSiblings = (list: string[]) => {
      let headNode: Record<string, unknown> | null = null;
      let prev: Record<string, unknown> | null = null;
      for (const mode of list) {
        const node: Record<string, unknown> = {
          memoizedProps: {
            'data-testid': `fastpick-prefix-option-${mode.toLowerCase()}`,
            value: mode,
          },
          sibling: null,
          child: null,
        };
        if (!headNode) {
          headNode = node;
        }
        if (prev) {
          prev.sibling = node;
        }
        prev = node;
      }
      return headNode;
    };

    const selectRootFiber: Record<string, unknown> = {
      memoizedProps: {
        value: currentMode,
        onValueChange: (nextMode: string) => {
          currentMode = nextMode;
          (selectRootFiber.memoizedProps as Record<string, unknown>).value = nextMode;
          switchedModes.push(nextMode);
        },
        children: options.useFiberSubtreeOptions ? null : optionElements,
      },
      child: options.useFiberSubtreeOptions ? buildFiberSiblings(modes) : null,
      return: null,
    };

    trigger.__reactFiber$test = {
      return: {
        return: selectRootFiber,
      },
    };
  }

  const windowListeners = new Map<string, Array<(event: MockEvent) => void>>();
  let observerCallback: (() => void) | null = null;
  let observerDisconnected = false;

  class MockMutationObserver {
    constructor(cb: () => void) {
      observerCallback = cb;
    }
    observe(): void {
      observerDisconnected = false;
    }
    disconnect(): void {
      observerDisconnected = true;
    }
  }

  const doc = {
    head,
    body,
    documentElement,
    activeElement: input as MockElement | null,
    hasFocus: () => true,
    createElement: (tag: string) => new MockElement(tag),
    getElementById: (id: string) => documentElement.querySelector(`#${id}`),
    querySelector: (selector: string) => documentElement.querySelector(selector),
    querySelectorAll: (selector: string) => documentElement.querySelectorAll(selector),
  };

  const rafQueue: Array<() => void> = [];

  const sandbox: Record<string, unknown> = {
    document: doc,
    navigator: { platform: options.platform ?? 'MacIntel', userAgent: 'Mac' },
    MutationObserver: MockMutationObserver,
    getComputedStyle: () => ({ display: 'flex', visibility: 'visible' }),
    requestAnimationFrame: (cb: () => void) => {
      rafQueue.push(cb);
      return rafQueue.length;
    },
    cancelAnimationFrame: () => {},
    queueMicrotask,
    setTimeout,
    clearTimeout,
    addEventListener: (type: string, fn: (event: MockEvent) => void) => {
      const list = windowListeners.get(type) ?? [];
      list.push(fn);
      windowListeners.set(type, list);
    },
    removeEventListener: (type: string, fn: (event: MockEvent) => void) => {
      const list = windowListeners.get(type) ?? [];
      windowListeners.set(
        type,
        list.filter((item) => item !== fn),
      );
    },
    __AGY_SEARCH_OPTIMIZER_BOOT__: {
      origin: 'https://127.0.0.1:443',
      hash: 'testhash12345678',
      platform: options.platform ?? 'darwin',
      settings: { ...DEFAULT_SETTINGS, ...(options.settings ?? {}) },
    },
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;

  vm.runInNewContext(code, sandbox, { filename: 'dist/client-ui.js' });

  const dispatchKeyDown = (init: Partial<MockEvent>): MockEvent => {
    const evt = createEvent('keydown', init);
    for (const fn of windowListeners.get('keydown') ?? []) {
      fn(evt);
    }
    return evt;
  };

  const flushRaf = (): void => {
    while (rafQueue.length > 0) {
      rafQueue.shift()?.();
    }
  };

  return {
    api: sandbox.__agySearchOptimizer as ClientApiHandle,
    doc,
    fastpick,
    trigger,
    input,
    externalInput,
    switchedModes,
    dispatchKeyDown,
    flushRaf,
    triggerMutation: () => observerCallback?.(),
    isObserverDisconnected: () => observerDisconnected,
  };
}

describe('client-ui bundle', () => {
  it('mounts top tab bar with localized labels, supports clicks and focus restoration', async () => {
    const h = await createClientHarness({ locale: 'zh-CN' });

    assert.equal(h.fastpick.getAttribute('data-agy-search-optimizer-active'), '1');
    assert.ok(h.doc.getElementById('agy-search-optimizer-style'));

    const bar = h.fastpick.querySelector(':scope > [data-agy-search-optimizer-bar="1"]');
    assert.ok(bar);
    const tabsWrap = bar.children[0];
    assert.ok(tabsWrap);
    assert.equal(tabsWrap.children.length, 5);
    assert.equal(tabsWrap.children[0]?.children[1]?.textContent, '命令');
    assert.equal(tabsWrap.children[4]?.children[1]?.textContent, '代码搜索');

    // Mousedown prevents default so input does not blur.
    const mdEvt = createEvent('mousedown');
    bar.dispatchEvent(mdEvt);
    assert.equal(mdEvt.defaultPrevented, true);

    // Click tab #2 (Files).
    const clickEvt = createEvent('click');
    tabsWrap.children[1]?.dispatchEvent(clickEvt);
    h.flushRaf();
    assert.deepEqual(h.switchedModes, ['Files']);
    assert.equal(h.input.focused, true);

    h.api.dispose();
    assert.equal(h.api.active, false);
    assert.equal(h.isObserverDisconnected(), true);
    assert.equal(h.fastpick.getAttribute('data-agy-search-optimizer-active'), null);
    assert.equal(h.doc.getElementById('agy-search-optimizer-style'), null);
  });

  it('discovers options from rendered Fiber subtree and supports zh-TW / en locales', async () => {
    const tw = await createClientHarness({
      locale: 'zh-TW',
      useFiberSubtreeOptions: true,
    });
    const twBar = tw.fastpick.querySelector(':scope > [data-agy-search-optimizer-bar="1"]');
    assert.equal(twBar?.children[0]?.children[1]?.children[1]?.textContent, '檔案');
    assert.equal(twBar?.children[0]?.children[4]?.children[1]?.textContent, '程式碼搜尋');
    tw.api.dispose();

    const en = await createClientHarness({ locale: 'en' });
    const enBar = en.fastpick.querySelector(':scope > [data-agy-search-optimizer-bar="1"]');
    assert.equal(enBar?.children[0]?.children[4]?.children[1]?.textContent, 'Code Search');
    en.api.dispose();
  });

  it('handles all three shortcut groups, macOS Option+Digit event.code, IME guard, and focus/visibility guards', async () => {
    const h = await createClientHarness({ locale: 'en' });

    // Option+ArrowRight -> Files
    const arrowRight = h.dispatchKeyDown({ altKey: true, key: 'ArrowRight' });
    assert.equal(arrowRight.defaultPrevented, true);
    assert.equal(h.switchedModes.at(-1), 'Files');

    // macOS Option+1 produces key='¡', code='Digit1' -> Commands
    const optOne = h.dispatchKeyDown({ altKey: true, key: '¡', code: 'Digit1' });
    assert.equal(optOne.defaultPrevented, true);
    assert.equal(h.switchedModes.at(-1), 'Commands');

    // Shift+Tab wraps backward from Commands -> Code Search
    const shiftTab = h.dispatchKeyDown({ shiftKey: true, key: 'Tab' });
    assert.equal(shiftTab.defaultPrevented, true);
    assert.equal(h.switchedModes.at(-1), 'Code Search');

    // IME composing must be ignored!
    const countBeforeIme = h.switchedModes.length;
    const ime1 = h.dispatchKeyDown({ key: 'Tab', isComposing: true });
    const ime2 = h.dispatchKeyDown({ key: 'Tab', keyCode: 229 });
    assert.equal(ime1.defaultPrevented, false);
    assert.equal(ime2.defaultPrevented, false);
    assert.equal(h.switchedModes.length, countBeforeIme);

    // Focus outside FastPick must NOT hijack shortcuts!
    h.doc.activeElement = h.externalInput;
    const externalTab = h.dispatchKeyDown({ key: 'Tab' });
    assert.equal(externalTab.defaultPrevented, false);
    assert.equal(h.switchedModes.length, countBeforeIme);

    // Hidden FastPick must NOT hijack shortcuts!
    h.doc.activeElement = h.input;
    h.fastpick.hidden = true;
    const hiddenTab = h.dispatchKeyDown({ key: 'Tab' });
    assert.equal(hiddenTab.defaultPrevented, false);
    h.fastpick.hidden = false;

    // Ancestor display:none (detected via checkVisibility) must NOT hijack shortcuts!
    h.fastpick.checkVisibility = () => false;
    const ancestorHiddenTab = h.dispatchKeyDown({ key: 'Tab' });
    assert.equal(ancestorHiddenTab.defaultPrevented, false);
    h.fastpick.checkVisibility = () => true;

    // Disabling shortcutsEnabled stops shortcuts while keeping bar visible.
    h.api.updateSettings({ ...DEFAULT_SETTINGS, shortcutsEnabled: false });
    const disabledTab = h.dispatchKeyDown({ key: 'Tab' });
    assert.equal(disabledTab.defaultPrevented, false);
    assert.equal(h.fastpick.getAttribute('data-agy-search-optimizer-active'), '1');

    // Disabling master enabled removes bar and active attr.
    h.api.updateSettings({ ...DEFAULT_SETTINGS, enabled: false });
    assert.equal(h.fastpick.getAttribute('data-agy-search-optimizer-active'), null);
    assert.equal(h.fastpick.querySelector(':scope > [data-agy-search-optimizer-bar="1"]'), null);

    h.api.dispose();
  });

  it('shows dynamic digit hint range and swallows out-of-range Option+Digit symbols', async () => {
    const h = await createClientHarness({
      locale: 'zh-CN',
      modes: ['Commands', 'Files', 'Conversations', 'Projects'],
    });

    const bar = h.fastpick.querySelector(':scope > [data-agy-search-optimizer-bar="1"]');
    const hint = bar?.children[1];
    assert.ok(hint?.textContent.includes('⌥1-4'));
    assert.equal(hint?.textContent.includes('⌥1-5'), false);

    // Pressing Option+5 (∞ on macOS) with only 4 modes should be swallowed without switching modes.
    const optFive = h.dispatchKeyDown({ altKey: true, key: '∞', code: 'Digit5' });
    assert.equal(optFive.defaultPrevented, true);
    assert.equal(h.switchedModes.length, 0);

    // When shortcutAltNumbers is disabled, Option+5 passes through normally.
    h.api.updateSettings({ ...DEFAULT_SETTINGS, shortcutAltNumbers: false });
    const optFiveAllowed = h.dispatchKeyDown({ altKey: true, key: '∞', code: 'Digit5' });
    assert.equal(optFiveAllowed.defaultPrevented, false);

    h.api.dispose();
  });

  it('safely falls back to native dropdown when React Fiber controller is unavailable', async () => {
    const h = await createClientHarness({ omitFiber: true });
    assert.equal(h.fastpick.getAttribute('data-agy-search-optimizer-active'), null);
    assert.equal(h.fastpick.querySelector(':scope > [data-agy-search-optimizer-bar="1"]'), null);
    h.api.dispose();
  });
});
