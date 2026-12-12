import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BOOLEAN_SETTING_KEYS,
  type CdpHostStatus,
  type ClientBootPayload,
  type SearchOptimizerSettings,
  type SettingsStore,
} from './types.js';

const DEFAULT_POLL_INTERVAL_MS = 2500;
const MAX_BACKOFF_INTERVAL_MS = 10_000;
const DEFAULT_OPEN_TIMEOUT_MS = 4000;
const DEFAULT_RPC_TIMEOUT_MS = 8000;
const SHUTDOWN_RPC_TIMEOUT_MS = 1200;

const HUB_TITLE_RE =
  /(?:(?:^| - |\(\d+\) )Antigravity(?:\s*(?:\([^)]+\)|\[[^\]]+\]))?|(?:\s|^)(?:\((?:SSH|WSL):\s*[^)]+\)|\[(?:SSH|WSL):\s*[^\]]+\]))$/;

const HUB_PATH_RE =
  /^\/(?:c\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}|powertools|customizations|automations)(?:\/|$)/;

export interface CdpTargetInfo {
  readonly id: string;
  readonly type?: string;
  readonly title?: string;
  readonly url?: string;
  readonly webSocketDebuggerUrl?: string;
}

export interface CdpClient {
  send<T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<T>;
  close(): void;
  readonly isOpen: boolean;
}

export interface ClientBundle {
  readonly code: string;
  readonly hash: string;
}

export interface PortDiscoveryOptions {
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly home?: string;
  readonly portFile?: string;
}

export interface ConnectCdpOptions {
  readonly openTimeoutMs?: number;
  readonly rpcTimeoutMs?: number;
}

export interface CdpHostOptions extends PortDiscoveryOptions {
  readonly settingsStore: SettingsStore;
  readonly clientBundlePath?: string;
  readonly pollIntervalMs?: number;
  readonly maxBackoffMs?: number;
  readonly fetchImpl?: typeof fetch;
  readonly connectImpl?: (wsUrl: string, options?: ConnectCdpOptions) => Promise<CdpClient>;
  readonly logger?: Pick<Console, 'error' | 'warn'>;
}

export interface CdpHost {
  start(): void;
  pollOnce(): Promise<void>;
  getStatus(): CdpHostStatus;
  stop(): Promise<void>;
}

interface AttachedClient {
  readonly id: string;
  readonly origin: string;
  readonly wsUrl: string;
  readonly cdp: CdpClient;
  scriptId: string | null;
  syncedRevision: number;
  syncChain: Promise<void>;
}

export function isLoopbackHost(hostname: string): boolean {
  return (
    hostname === '127.0.0.1' ||
    hostname === 'localhost' ||
    hostname === '[::1]' ||
    hostname === '::1'
  );
}

export function isLoopbackWsUrl(rawUrl: string | undefined): rawUrl is string {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return false;
  }
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'ws:' && isLoopbackHost(parsed.hostname);
  } catch {
    return false;
  }
}

export function antigravityUserDataDir(options: PortDiscoveryOptions = {}): string {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();

  const override = env.ANTIGRAVITY_USER_DATA_DIR?.trim();
  if (override) {
    return override;
  }
  if (platform === 'win32') {
    return join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'Antigravity');
  }
  if (platform === 'darwin') {
    return join(home, 'Library', 'Application Support', 'Antigravity');
  }
  return join(env.XDG_CONFIG_HOME || join(home, '.config'), 'Antigravity');
}

export function devToolsPortFile(options: PortDiscoveryOptions = {}): string {
  const env = options.env ?? process.env;
  return (
    options.portFile ||
    env.ANTIGRAVITY_CDP_PORT_FILE?.trim() ||
    env.AGY_BROWSER_ACTIVE_PORT_FILE?.trim() ||
    join(antigravityUserDataDir(options), 'DevToolsActivePort')
  );
}

export function parseDevToolsPort(portFileContent: string): number {
  const firstLine = portFileContent.split(/\r?\n/, 1)[0]?.trim() ?? '';
  if (!/^\d{1,5}$/.test(firstLine)) {
    throw new Error(`Invalid CDP port value in DevToolsActivePort: "${firstLine}"`);
  }
  const port = Number.parseInt(firstLine, 10);
  if (port < 1 || port > 65535) {
    throw new Error(`CDP port out of range (1-65535): ${port}`);
  }
  return port;
}

// Antigravity < 2.40 served the Hub over https://127.0.0.1; 2.40+ serves it over http://127.0.0.1.
export function isLoopbackHubPage(target: CdpTargetInfo | null | undefined): boolean {
  if (!target || target.type !== 'page' || typeof target.url !== 'string') {
    return false;
  }
  try {
    const parsed = new URL(target.url);
    return (
      (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
      isLoopbackHost(parsed.hostname)
    );
  } catch {
    return false;
  }
}

export function isHubTarget(target: CdpTargetInfo | null | undefined): boolean {
  if (!isLoopbackHubPage(target) || !target?.url) {
    return false;
  }
  const title = target.title ?? '';
  if (HUB_TITLE_RE.test(title)) {
    return true;
  }
  try {
    const pathname = new URL(target.url).pathname;
    return HUB_PATH_RE.test(pathname);
  } catch {
    return false;
  }
}

export async function loadClientBundle(bundlePath: string): Promise<ClientBundle> {
  const code = await readFile(bundlePath, 'utf8');
  const hash = createHash('sha256').update(code, 'utf8').digest('hex').slice(0, 16);
  return { code, hash };
}

export function buildInjectedSource(bundle: ClientBundle, boot: ClientBootPayload): string {
  return [
    `if (location.origin === ${JSON.stringify(boot.origin)} && window === window.top) {`,
    '  (function(__AGY_SEARCH_OPTIMIZER_BOOT__) {',
    bundle.code,
    `  })(${JSON.stringify(boot)});`,
    '}',
    '',
  ].join('\n');
}

export function connectCdp(wsUrl: string, options: ConnectCdpOptions = {}): Promise<CdpClient> {
  if (!isLoopbackWsUrl(wsUrl)) {
    return Promise.reject(new Error(`Refusing to connect to non-loopback CDP URL: ${wsUrl}`));
  }

  const WebSocketCtor = globalThis.WebSocket;
  if (typeof WebSocketCtor !== 'function') {
    return Promise.reject(
      new Error('Node.js >= 22 with built-in global WebSocket is required for CDP host.'),
    );
  }

  const openTimeoutMs = options.openTimeoutMs ?? DEFAULT_OPEN_TIMEOUT_MS;
  const defaultRpcTimeoutMs = options.rpcTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;

  return new Promise<CdpClient>((resolveConnect, rejectConnect) => {
    const socket = new WebSocketCtor(wsUrl);
    let settled = false;
    let closed = false;
    let sequence = 0;

    interface PendingCall {
      resolve: (value: Record<string, unknown>) => void;
      reject: (reason: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }

    const pending = new Map<number, PendingCall>();

    const openTimer = setTimeout(() => {
      if (!settled) {
        settled = true;
        closed = true;
        try {
          socket.close();
        } catch {
          // Ignore close errors during open timeout.
        }
        rejectConnect(new Error(`CDP WebSocket open timeout after ${openTimeoutMs}ms`));
      }
    }, openTimeoutMs);
    openTimer.unref?.();

    function failAllPending(reason: Error): void {
      for (const [id, entry] of pending) {
        clearTimeout(entry.timer);
        pending.delete(id);
        entry.reject(reason);
      }
    }

    socket.addEventListener('open', () => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(openTimer);

      const client: CdpClient = {
        get isOpen(): boolean {
          return !closed && socket.readyState === WebSocketCtor.OPEN;
        },
        send<T = Record<string, unknown>>(
          method: string,
          params: Record<string, unknown> = {},
          timeoutMs: number = defaultRpcTimeoutMs,
        ): Promise<T> {
          if (closed || socket.readyState !== WebSocketCtor.OPEN) {
            return Promise.reject(new Error(`CDP socket is not open (method: ${method})`));
          }

          const id = ++sequence;
          return new Promise<T>((resolveCall, rejectCall) => {
            const timer = setTimeout(() => {
              pending.delete(id);
              rejectCall(new Error(`CDP RPC timeout (${timeoutMs}ms): ${method}`));
            }, timeoutMs);
            timer.unref?.();

            pending.set(id, {
              resolve: (val) => resolveCall(val as T),
              reject: rejectCall,
              timer,
            });

            try {
              socket.send(JSON.stringify({ id, method, params }));
            } catch (error) {
              clearTimeout(timer);
              pending.delete(id);
              rejectCall(
                error instanceof Error ? error : new Error(`CDP send failed: ${String(error)}`),
              );
            }
          });
        },
        close(): void {
          if (closed) {
            return;
          }
          closed = true;
          failAllPending(new Error('CDP socket closed'));
          try {
            socket.close();
          } catch {
            // Ignore close errors.
          }
        },
      };

      resolveConnect(client);
    });

    socket.addEventListener('message', (event) => {
      const raw = typeof event.data === 'string' ? event.data : String(event.data ?? '');
      let message: { id?: number; result?: Record<string, unknown>; error?: { message?: string } };
      try {
        message = JSON.parse(raw) as typeof message;
      } catch {
        return;
      }
      if (typeof message.id !== 'number') {
        return;
      }
      const entry = pending.get(message.id);
      if (!entry) {
        return;
      }
      clearTimeout(entry.timer);
      pending.delete(message.id);
      if (message.error) {
        entry.reject(new Error(message.error.message || 'CDP RPC error'));
      } else {
        entry.resolve(message.result ?? {});
      }
    });

    socket.addEventListener('error', () => {
      const err = new Error('CDP WebSocket connection error');
      if (!settled) {
        settled = true;
        closed = true;
        clearTimeout(openTimer);
        rejectConnect(err);
      } else {
        closed = true;
        failAllPending(err);
      }
    });

    socket.addEventListener('close', () => {
      const err = new Error('CDP WebSocket closed');
      closed = true;
      if (!settled) {
        settled = true;
        clearTimeout(openTimer);
        rejectConnect(err);
      } else {
        failAllPending(err);
      }
    });
  });
}

function defaultClientBundlePath(): string {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  return resolve(currentDir, 'client-ui.js');
}

function settingsEqual(
  candidate: Record<string, unknown> | null | undefined,
  expected: SearchOptimizerSettings,
): boolean {
  if (!candidate || typeof candidate !== 'object') {
    return false;
  }
  return BOOLEAN_SETTING_KEYS.every((key) => candidate[key] === expected[key]);
}

function formatErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

export function createCdpHost(options: CdpHostOptions): CdpHost {
  const { settingsStore } = options;
  const platform = options.platform ?? process.platform;
  const portFile = devToolsPortFile(options);
  const bundlePath = options.clientBundlePath ?? defaultClientBundlePath();
  const basePollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const maxBackoffMs = options.maxBackoffMs ?? MAX_BACKOFF_INTERVAL_MS;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const connectImpl = options.connectImpl ?? connectCdp;

  const clients = new Map<string, AttachedClient>();
  let bundlePromise: Promise<ClientBundle> | null = null;
  let stopped = false;
  let polling = false;
  let activePollPromise: Promise<void> | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let consecutiveFailures = 0;
  let currentPort: number | null = null;
  let lastError: string | null = null;
  let settingsRevision = 0;

  function getBundle(): Promise<ClientBundle> {
    if (!bundlePromise) {
      bundlePromise = loadClientBundle(bundlePath).catch((error) => {
        bundlePromise = null;
        throw error;
      });
    }
    return bundlePromise;
  }

  async function detachClient(
    client: AttachedClient,
    timeoutMs: number = SHUTDOWN_RPC_TIMEOUT_MS,
  ): Promise<void> {
    clients.delete(client.id);
    try {
      if (client.cdp.isOpen) {
        if (client.scriptId) {
          await client.cdp
            .send(
              'Page.removeScriptToEvaluateOnNewDocument',
              { identifier: client.scriptId },
              timeoutMs,
            )
            .catch(() => {});
        }
        await client.cdp
          .send(
            'Runtime.evaluate',
            {
              expression: 'try { globalThis.__agySearchOptimizer?.dispose?.(); } catch {}',
            },
            timeoutMs,
          )
          .catch(() => {});
      }
    } finally {
      client.cdp.close();
    }
  }

  function pushSettingsToClient(client: AttachedClient, bundle: ClientBundle): Promise<void> {
    const run = async (): Promise<void> => {
      if (stopped || !client.cdp.isOpen || clients.get(client.id) !== client) {
        return;
      }
      const settings = settingsStore.get();
      const revision = settingsRevision;

      // Refresh the registered new-document script so reloads/navigations boot with latest settings.
      const nextSource = buildInjectedSource(bundle, {
        origin: client.origin,
        hash: bundle.hash,
        platform,
        settings,
      });
      const added = await client.cdp.send<{ identifier?: string }>(
        'Page.addScriptToEvaluateOnNewDocument',
        { source: nextSource },
      );
      const nextScriptId = typeof added.identifier === 'string' ? added.identifier : null;
      const prevScriptId = client.scriptId;
      if (nextScriptId) {
        client.scriptId = nextScriptId;
        if (prevScriptId && prevScriptId !== nextScriptId) {
          await client.cdp
            .send(
              'Page.removeScriptToEvaluateOnNewDocument',
              { identifier: prevScriptId },
              SHUTDOWN_RPC_TIMEOUT_MS,
            )
            .catch(() => {});
        }
      }

      await client.cdp.send('Runtime.evaluate', {
        expression: `try { globalThis.__agySearchOptimizer?.updateSettings?.(${JSON.stringify(settings)}); } catch {}`,
      });
      client.syncedRevision = revision;
    };

    const task = client.syncChain.then(run, run);
    client.syncChain = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  async function attachTarget(target: CdpTargetInfo, bundle: ClientBundle): Promise<void> {
    if (!target.url || !isLoopbackWsUrl(target.webSocketDebuggerUrl)) {
      throw new Error(`Invalid CDP WebSocket URL for target ${target.id}`);
    }

    const origin = new URL(target.url).origin;
    const settings = settingsStore.get();
    const revisionAtAttach = settingsRevision;
    const source = buildInjectedSource(bundle, {
      origin,
      hash: bundle.hash,
      platform,
      settings,
    });

    const cdp = await connectImpl(target.webSocketDebuggerUrl);
    if (stopped) {
      cdp.close();
      return;
    }
    let scriptId: string | null = null;

    try {
      await cdp.send('Page.enable');
      const added = await cdp.send<{ identifier?: string }>(
        'Page.addScriptToEvaluateOnNewDocument',
        {
          source,
        },
      );
      scriptId = typeof added.identifier === 'string' ? added.identifier : null;

      const evaluated = await cdp.send<{ exceptionDetails?: { text?: string } }>(
        'Runtime.evaluate',
        { expression: source },
      );
      if (evaluated.exceptionDetails) {
        throw new Error(
          `Client script evaluation error: ${evaluated.exceptionDetails.text ?? 'unknown exception'}`,
        );
      }

      if (stopped) {
        if (scriptId) {
          await cdp
            .send(
              'Page.removeScriptToEvaluateOnNewDocument',
              { identifier: scriptId },
              SHUTDOWN_RPC_TIMEOUT_MS,
            )
            .catch(() => {});
        }
        await cdp
          .send(
            'Runtime.evaluate',
            { expression: 'try { globalThis.__agySearchOptimizer?.dispose?.(); } catch {}' },
            SHUTDOWN_RPC_TIMEOUT_MS,
          )
          .catch(() => {});
        cdp.close();
        return;
      }

      const attached: AttachedClient = {
        id: target.id,
        origin,
        wsUrl: target.webSocketDebuggerUrl,
        cdp,
        scriptId,
        syncedRevision: revisionAtAttach,
        syncChain: Promise.resolve(),
      };
      clients.set(target.id, attached);

      // Re-sync immediately if settings changed while attachTarget was in flight.
      if (settingsRevision !== revisionAtAttach) {
        await pushSettingsToClient(attached, bundle);
      }
    } catch (error) {
      if (scriptId && cdp.isOpen) {
        await cdp
          .send(
            'Page.removeScriptToEvaluateOnNewDocument',
            { identifier: scriptId },
            SHUTDOWN_RPC_TIMEOUT_MS,
          )
          .catch(() => {});
      }
      cdp.close();
      throw error;
    }
  }

  async function syncAttachedClient(client: AttachedClient, bundle: ClientBundle): Promise<void> {
    if (!client.cdp.isOpen) {
      clients.delete(client.id);
      return;
    }

    const probeExpr = [
      `location.origin === ${JSON.stringify(client.origin)}`,
      `? ({ alive: globalThis.__agySearchOptimizer?.hash === ${JSON.stringify(bundle.hash)} && globalThis.__agySearchOptimizer?.active === true,`,
      "ready: document.readyState !== 'loading',",
      'settings: globalThis.__agySearchOptimizer?.getSettings?.() ?? null }) : null',
    ].join(' ');

    const result = await client.cdp.send<{
      result?: {
        value?: {
          alive?: boolean;
          ready?: boolean;
          settings?: Record<string, unknown> | null;
        } | null;
      };
    }>('Runtime.evaluate', {
      expression: probeExpr,
      returnByValue: true,
    });

    const probe = result.result?.value;
    if (!probe) {
      return;
    }

    if (probe.ready && !probe.alive) {
      const settings = settingsStore.get();
      const source = buildInjectedSource(bundle, {
        origin: client.origin,
        hash: bundle.hash,
        platform,
        settings,
      });
      const evaluated = await client.cdp.send<{ exceptionDetails?: { text?: string } }>(
        'Runtime.evaluate',
        { expression: source },
      );
      if (evaluated.exceptionDetails) {
        throw new Error(
          `Client re-injection error: ${evaluated.exceptionDetails.text ?? 'unknown exception'}`,
        );
      }
      await pushSettingsToClient(client, bundle);
      return;
    }

    const currentSettings = settingsStore.get();
    if (
      probe.alive &&
      (client.syncedRevision !== settingsRevision ||
        !settingsEqual(probe.settings, currentSettings))
    ) {
      await pushSettingsToClient(client, bundle);
    }
  }

  async function broadcastSettings(): Promise<void> {
    if (stopped) {
      return;
    }
    let bundle: ClientBundle;
    try {
      bundle = await getBundle();
    } catch {
      return;
    }
    await Promise.allSettled(
      [...clients.values()].map(async (client) => {
        try {
          await pushSettingsToClient(client, bundle);
        } catch {
          clients.delete(client.id);
          client.cdp.close();
        }
      }),
    );
  }

  const unsubscribeSettings = settingsStore.onChange(() => {
    settingsRevision += 1;
    void broadcastSettings();
  });

  async function runPoll(): Promise<void> {
    const bundle = await getBundle();
    const portContent = await readFile(portFile, 'utf8');
    const port = parseDevToolsPort(portContent);
    currentPort = port;

    const response = await fetchImpl(`http://127.0.0.1:${port}/json/list`, {
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) {
      throw new Error(`CDP target list request failed with HTTP ${response.status}`);
    }

    const targets = (await response.json()) as unknown;
    if (!Array.isArray(targets)) {
      throw new Error('CDP target list response was not a JSON array');
    }

    const hubMap = new Map<string, CdpTargetInfo>();
    for (const rawTarget of targets) {
      const target = rawTarget as CdpTargetInfo;
      if (!target || typeof target.id !== 'string' || !target.url) {
        continue;
      }
      const existing = clients.get(target.id);
      let keepExisting = false;
      if (existing && isLoopbackHubPage(target)) {
        try {
          keepExisting = new URL(target.url).origin === existing.origin;
        } catch {
          keepExisting = false;
        }
      }
      if (isHubTarget(target) || keepExisting) {
        hubMap.set(target.id, target);
      }
    }

    const detachTasks: Array<Promise<void>> = [];
    for (const [id, client] of clients) {
      const current = hubMap.get(id);
      if (!current || !current.url) {
        detachTasks.push(detachClient(client));
        continue;
      }
      let nextOrigin = '';
      try {
        nextOrigin = new URL(current.url).origin;
      } catch {
        detachTasks.push(detachClient(client));
        continue;
      }
      if (
        nextOrigin !== client.origin ||
        current.webSocketDebuggerUrl !== client.wsUrl ||
        !client.cdp.isOpen
      ) {
        detachTasks.push(detachClient(client));
      }
    }
    if (detachTasks.length > 0) {
      await Promise.allSettled(detachTasks);
    }

    let firstAttachError: string | null = null;
    for (const target of hubMap.values()) {
      if (stopped) {
        break;
      }
      const existing = clients.get(target.id);
      if (!existing) {
        try {
          await attachTarget(target, bundle);
        } catch (error) {
          if (!firstAttachError) {
            firstAttachError = formatErrorMessage(error);
          }
        }
      } else {
        try {
          await syncAttachedClient(existing, bundle);
        } catch (error) {
          clients.delete(existing.id);
          existing.cdp.close();
          if (!firstAttachError) {
            firstAttachError = formatErrorMessage(error);
          }
        }
      }
    }

    if (firstAttachError) {
      lastError = firstAttachError;
      consecutiveFailures += 1;
    } else {
      lastError = null;
      consecutiveFailures = 0;
    }
  }

  async function pollOnce(): Promise<void> {
    if (stopped || polling) {
      return;
    }
    polling = true;
    const task = (async () => {
      try {
        await runPoll();
      } catch (error) {
        lastError = formatErrorMessage(error);
        consecutiveFailures += 1;
        if (clients.size > 0) {
          await Promise.allSettled(
            [...clients.values()].filter((c) => !c.cdp.isOpen).map((c) => detachClient(c)),
          );
        }
      } finally {
        polling = false;
        activePollPromise = null;
      }
    })();
    activePollPromise = task;
    await task;
  }

  function scheduleNextPoll(): void {
    if (stopped) {
      return;
    }
    const multiplier = Math.min(4, 2 ** Math.min(consecutiveFailures, 2));
    const delay = Math.min(
      maxBackoffMs,
      consecutiveFailures > 0 ? basePollIntervalMs * multiplier : basePollIntervalMs,
    );
    pollTimer = setTimeout(() => {
      pollTimer = null;
      void pollOnce().finally(() => {
        scheduleNextPoll();
      });
    }, delay);
    pollTimer.unref?.();
  }

  return {
    start(): void {
      if (stopped) {
        return;
      }
      void pollOnce().finally(() => {
        scheduleNextPoll();
      });
    },
    pollOnce,
    getStatus(): CdpHostStatus {
      return {
        ok: clients.size > 0 && lastError === null,
        portFile,
        port: currentPort,
        attachedTargets: clients.size,
        lastError,
        settings: settingsStore.get(),
        settingsFile: settingsStore.filePath,
        settingsLoadError: settingsStore.getLoadError(),
      };
    },
    async stop(): Promise<void> {
      if (stopped) {
        return;
      }
      stopped = true;
      unsubscribeSettings();
      if (pollTimer !== null) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
      if (activePollPromise) {
        await Promise.race([
          activePollPromise,
          new Promise<void>((r) => {
            const t = setTimeout(r, SHUTDOWN_RPC_TIMEOUT_MS);
            t.unref?.();
          }),
        ]);
      }
      const snapshot = [...clients.values()];
      await Promise.allSettled(
        snapshot.map((client) => detachClient(client, SHUTDOWN_RPC_TIMEOUT_MS)),
      );
      clients.clear();
    },
  };
}
