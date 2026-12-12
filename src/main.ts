import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCdpHost } from './cdp-host.js';
import { createSettingsStore } from './settings.js';
import { startWebUiServer, type WebUiServer } from './web-ui.js';

const HARD_SHUTDOWN_TIMEOUT_MS = 3000;

async function resolvePluginVersion(pluginRoot: string, env: NodeJS.ProcessEnv): Promise<string> {
  const fromEnv = env.AGY_SEARCH_OPTIMIZER_VERSION?.trim();
  if (fromEnv) {
    return fromEnv;
  }
  try {
    const raw = await readFile(join(pluginRoot, 'plugin.json'), 'utf8');
    const parsed = JSON.parse(raw) as { version?: unknown };
    if (typeof parsed.version === 'string' && parsed.version.trim()) {
      return parsed.version.trim();
    }
  } catch {
    // Fall back to default version string.
  }
  return '0.1.1';
}

export interface RunningSidecar {
  readonly version: string;
  readonly webUiPort: number;
  shutdown(): Promise<void>;
}

export interface StartSidecarOptions {
  readonly pluginRoot?: string;
  readonly clientBundlePath?: string;
  readonly dataDir?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly logger?: Pick<Console, 'error' | 'warn'>;
}

export async function startSidecar(options: StartSidecarOptions = {}): Promise<RunningSidecar> {
  const env = options.env ?? process.env;
  const logger = options.logger ?? console;
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const pluginRoot = options.pluginRoot ?? resolve(currentDir, '..');
  const clientBundlePath = options.clientBundlePath ?? join(pluginRoot, 'dist', 'client-ui.js');

  const version = await resolvePluginVersion(pluginRoot, env);
  const settingsStore = await createSettingsStore({ dataDir: options.dataDir, env });
  const cdpHost = createCdpHost({
    settingsStore,
    clientBundlePath,
    env,
    logger,
  });

  cdpHost.start();

  let webUi: WebUiServer = {
    port: 0,
    async close(): Promise<void> {},
  };

  try {
    webUi = await startWebUiServer({
      version,
      env,
      getStatus: () => cdpHost.getStatus(),
      onPatchSettings: (patch) => settingsStore.set(patch),
    });
  } catch (error) {
    logger.error(
      `[agy-search-optimizer] Failed to start sidecar Web UI server: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  let closing: Promise<void> | null = null;
  function shutdown(): Promise<void> {
    if (!closing) {
      closing = Promise.allSettled([cdpHost.stop(), webUi.close()]).then(() => undefined);
    }
    return closing;
  }

  return {
    version,
    webUiPort: webUi.port,
    shutdown,
  };
}

function isDirectExecution(): boolean {
  if (process.env.NODE_TEST_CONTEXT) {
    return false;
  }
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  try {
    const current = realpathSync(fileURLToPath(import.meta.url));
    const invoked = realpathSync(entry);
    if (basename(invoked) !== 'main.mjs' && basename(invoked) !== 'main.ts') {
      return false;
    }
    if (process.platform === 'win32') {
      return current.toLowerCase() === invoked.toLowerCase();
    }
    return current === invoked;
  } catch {
    return false;
  }
}

if (isDirectExecution()) {
  let shuttingDown = false;
  let running: RunningSidecar | null = null;

  const handleExitSignal = (signal: NodeJS.Signals): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;

    const deadline = setTimeout(() => {
      console.error(`[agy-search-optimizer] Shutdown timed out on ${signal}; forcing exit.`);
      process.exit(1);
    }, HARD_SHUTDOWN_TIMEOUT_MS);
    deadline.unref?.();

    const finish = running ? running.shutdown() : Promise.resolve();
    void finish.finally(() => {
      clearTimeout(deadline);
      process.exit(0);
    });
  };

  process.on('SIGINT', handleExitSignal);
  process.on('SIGTERM', handleExitSignal);
  process.on('uncaughtException', (error) => {
    console.error('[agy-search-optimizer] Uncaught exception:', error);
  });
  process.on('unhandledRejection', (reason) => {
    console.error('[agy-search-optimizer] Unhandled rejection:', reason);
  });

  startSidecar()
    .then((instance) => {
      running = instance;
      if (shuttingDown) {
        void instance.shutdown();
      }
    })
    .catch((error) => {
      console.error('[agy-search-optimizer] Fatal startup error:', error);
      process.exit(1);
    });
}
