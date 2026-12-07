#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PLUGIN_NAME = 'agy-search-optimizer';
export const LEGACY_PLUGIN_NAME = 'agy-search-tabs';
export const MIN_NODE_MAJOR = 22;

export const RUNTIME_FILES = Object.freeze([
  'plugin.json',
  'sidecars/search-optimizer/sidecar.json',
  'dist/main.mjs',
  'dist/client-ui.js',
  'assets/logo.svg',
  'scripts/install.mjs',
]);

export const OPTIONAL_DOC_FILES = Object.freeze(['README.md', 'CHANGELOG.md', 'LICENSE']);

const __dirname = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(__dirname, '..');

export function getHomeDir(env = process.env, platform = process.platform) {
  if (platform === 'win32') {
    const drivePath = env.HOMEDRIVE && env.HOMEPATH ? `${env.HOMEDRIVE}${env.HOMEPATH}` : '';
    return env.USERPROFILE || drivePath || env.HOME || homedir();
  }
  return env.HOME || env.USERPROFILE || homedir();
}

export function normalizeComparePath(inputPath, platform = process.platform) {
  const resolved = resolve(inputPath);
  if (platform === 'win32' || platform === 'darwin') {
    return resolved.toLowerCase();
  }
  return resolved;
}

export function defaultGlobalPluginDir(env = process.env, platform = process.platform) {
  const geminiHome = env.GEMINI_HOME?.trim();
  if (geminiHome) {
    return join(geminiHome, 'config', 'plugins', PLUGIN_NAME);
  }
  return join(getHomeDir(env, platform), '.gemini', 'config', 'plugins', PLUGIN_NAME);
}

export function defaultSettingsFilePath(env = process.env, platform = process.platform) {
  const override = env.AGY_SEARCH_OPTIMIZER_DATA_DIR?.trim();
  if (override) {
    return join(override, 'settings.json');
  }
  return join(
    getHomeDir(env, platform),
    '.gemini',
    'antigravity',
    'plugin_data',
    PLUGIN_NAME,
    'settings.json',
  );
}

export function defaultDevToolsPortFile(env = process.env, platform = process.platform) {
  const override =
    env.ANTIGRAVITY_CDP_PORT_FILE?.trim() || env.AGY_BROWSER_ACTIVE_PORT_FILE?.trim();
  if (override) {
    return override;
  }
  const userDataOverride = env.ANTIGRAVITY_USER_DATA_DIR?.trim();
  if (userDataOverride) {
    return join(userDataOverride, 'DevToolsActivePort');
  }
  const home = getHomeDir(env, platform);
  if (platform === 'win32') {
    return join(
      env.APPDATA || join(home, 'AppData', 'Roaming'),
      'Antigravity',
      'DevToolsActivePort',
    );
  }
  if (platform === 'darwin') {
    return join(home, 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort');
  }
  return join(env.XDG_CONFIG_HOME || join(home, '.config'), 'Antigravity', 'DevToolsActivePort');
}

export function parseArgs(argv) {
  const args = [...argv];
  let command = 'install';
  let targetDir = null;
  let projectDir = null;
  let sourceDir = null;
  let enablePlugin = true;
  let quiet = false;
  let help = false;

  const knownCommands = new Set(['install', 'update', 'uninstall', 'doctor', 'status', 'help']);
  if (args[0] && !args[0].startsWith('-') && knownCommands.has(args[0])) {
    command = args.shift();
  }

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '-h' || arg === '--help') {
      help = true;
    } else if (arg === '-q' || arg === '--quiet') {
      quiet = true;
    } else if (arg === '--no-enable') {
      enablePlugin = false;
    } else if (arg === '--target') {
      const next = args[++i];
      if (!next) {
        throw new Error('Missing value for --target');
      }
      targetDir = resolve(next);
    } else if (arg === '--from') {
      const next = args[++i];
      if (!next) {
        throw new Error('Missing value for --from');
      }
      sourceDir = resolve(next);
    } else if (arg === '--project') {
      const peek = args[i + 1];
      if (peek && !peek.startsWith('-')) {
        projectDir = resolve(args[++i]);
      } else {
        projectDir = process.cwd();
      }
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (command === 'status') {
    command = 'doctor';
  }
  if (help) {
    command = 'help';
  }

  return {
    command,
    targetDir,
    projectDir,
    sourceDir,
    enablePlugin,
    quiet,
  };
}

export function resolveTargetDir(options, env = process.env, platform = process.platform) {
  if (options.targetDir) {
    return { dir: resolve(options.targetDir), isGlobal: false };
  }
  if (options.projectDir) {
    return {
      dir: join(resolve(options.projectDir), '.agents', 'plugins', PLUGIN_NAME),
      isGlobal: false,
    };
  }
  return { dir: defaultGlobalPluginDir(env, platform), isGlobal: true };
}

function isSameOrAncestor(candidateDir, childDir, platform = process.platform) {
  const normCandidate = normalizeComparePath(candidateDir, platform);
  const normChild = normalizeComparePath(childDir, platform);
  if (normCandidate === normChild) {
    return true;
  }
  const sep = platform === 'win32' ? '\\' : '/';
  const prefix = normCandidate.endsWith(sep) ? normCandidate : `${normCandidate}${sep}`;
  return normChild.startsWith(prefix);
}

async function assertSafeTargetDir(
  targetDir,
  sourceRoot,
  platform = process.platform,
  options = {},
) {
  const { allowSelfInstalled = false } = options;
  const sourceHasSrc = existsSync(join(sourceRoot, 'src'));
  const sameDir =
    normalizeComparePath(targetDir, platform) === normalizeComparePath(sourceRoot, platform);

  if (sameDir && allowSelfInstalled && !sourceHasSrc) {
    // Allow uninstalling from the installed plugin's own scripts/install.mjs copy.
  } else if (isSameOrAncestor(targetDir, sourceRoot, platform)) {
    if (sameDir && !sourceHasSrc) {
      throw new Error(
        `Cannot install/update from an already-installed directory into itself (${targetDir}). Pass --from <source-dir> or re-run "agy plugin install" / install.sh / install.ps1.`,
      );
    }
    throw new Error(`Refusing to modify source repository or its ancestor: ${targetDir}`);
  }

  if (!existsSync(targetDir)) {
    return;
  }

  const info = await stat(targetDir);
  if (!info.isDirectory()) {
    throw new Error(`Target path exists and is not a directory: ${targetDir}`);
  }

  if (existsSync(join(targetDir, 'src'))) {
    throw new Error(`Refusing to overwrite directory containing src/: ${targetDir}`);
  }

  const entries = await readdir(targetDir);
  if (entries.length === 0) {
    return;
  }

  const manifestPath = join(targetDir, 'plugin.json');
  if (!existsSync(manifestPath)) {
    throw new Error(`Refusing to overwrite non-empty directory without plugin.json: ${targetDir}`);
  }

  let parsed;
  try {
    parsed = JSON.parse(await readFile(manifestPath, 'utf8'));
  } catch {
    throw new Error(`Refusing to overwrite directory with unreadable plugin.json: ${targetDir}`);
  }

  if (parsed?.name !== PLUGIN_NAME) {
    throw new Error(
      `Refusing to overwrite plugin "${parsed?.name ?? 'unknown'}" at ${targetDir} (expected "${PLUGIN_NAME}")`,
    );
  }
}

export function pickWindowsExecutable(whereStdout) {
  const lines = String(whereStdout ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) {
    return null;
  }
  const preferredExts = ['.exe', '.cmd', '.bat', '.com'];
  for (const ext of preferredExts) {
    const match = lines.find((line) => line.toLowerCase().endsWith(ext));
    if (match) {
      return match;
    }
  }
  return lines[0] ?? null;
}

export function buildWindowsCmdLine(executable, args) {
  const quoteArg = (value) => `"${String(value).replace(/"/g, '""')}"`;
  const inner = [executable, ...args].map(quoteArg).join(' ');
  // Wrap the entire command string in outer quotes so `cmd.exe /d /s /c`
  // strips ONLY the outer pair and preserves quoting on executable and args.
  return `"${inner}"`;
}

export function spawnAgySync(args, options = {}) {
  const platform = options.platform ?? process.platform;
  const spawnImpl = options.spawnSyncImpl ?? spawnSync;
  const direct = spawnImpl('agy', args, {
    encoding: 'utf8',
    timeout: 15_000,
    ...options,
  });

  if (direct.error?.code === 'ENOENT' && platform === 'win32') {
    const where = spawnImpl('where.exe', ['agy'], { encoding: 'utf8', timeout: 5000 });
    const resolved = pickWindowsExecutable(where.stdout);
    if (resolved) {
      const cmdLine = buildWindowsCmdLine(resolved, args);
      return spawnImpl('cmd.exe', ['/d', '/s', '/c', cmdLine], {
        encoding: 'utf8',
        timeout: 15_000,
        windowsVerbatimArguments: true,
        ...options,
      });
    }
  }

  return direct;
}

async function copyPluginFiles(sourceRoot, destDir) {
  const missing = [];
  for (const rel of RUNTIME_FILES) {
    if (!existsSync(join(sourceRoot, rel))) {
      missing.push(rel);
    }
  }
  if (missing.length > 0) {
    throw new Error(
      `Missing required built plugin files in ${sourceRoot}: ${missing.join(', ')}. Run "pnpm run build" first.`,
    );
  }

  const filesToCopy = [
    ...RUNTIME_FILES,
    ...OPTIONAL_DOC_FILES.filter((rel) => existsSync(join(sourceRoot, rel))),
  ];

  // Copy plugin.json last so partial copies never advance manifest state.
  const ordered = [...filesToCopy.filter((f) => f !== 'plugin.json'), 'plugin.json'];

  await mkdir(destDir, { recursive: true });
  for (const rel of ordered) {
    const srcPath = join(sourceRoot, rel);
    const dstPath = join(destDir, rel);
    await mkdir(dirname(dstPath), { recursive: true });
    const tmpPath = `${dstPath}.${randomUUID()}.tmp`;
    try {
      await copyFile(srcPath, tmpPath);
      await rename(tmpPath, dstPath);
    } catch (error) {
      await rm(tmpPath, { force: true }).catch(() => {});
      throw error;
    }
  }

  return ordered;
}

export async function installPlugin(options = {}) {
  const sourceRoot = resolve(options.sourceDir ?? REPO_ROOT);
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const { dir: targetDir, isGlobal } = resolveTargetDir(options, env, platform);
  const log = options.quiet ? () => {} : (options.log ?? console.log);

  await assertSafeTargetDir(targetDir, sourceRoot, platform);

  const parentDir = dirname(targetDir);
  await mkdir(parentDir, { recursive: true });

  const stageDir = join(parentDir, `.${PLUGIN_NAME}.stage-${randomUUID()}`);
  const trashDir = join(parentDir, `.${PLUGIN_NAME}.trash-${randomUUID()}`);
  let copiedFiles = [];

  try {
    copiedFiles = await copyPluginFiles(sourceRoot, stageDir);

    const existed = existsSync(targetDir);
    if (existed) {
      let movedOld = false;
      try {
        await rename(targetDir, trashDir);
        movedOld = true;
      } catch (error) {
        const code = error?.code;
        if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
          // Locked files on Windows: fall back to atomic per-file swap in place.
          copiedFiles = await copyPluginFiles(sourceRoot, targetDir);
          await rm(stageDir, { recursive: true, force: true }).catch(() => {});
        } else {
          throw error;
        }
      }

      if (movedOld) {
        try {
          await rename(stageDir, targetDir);
        } catch (error) {
          await rename(trashDir, targetDir).catch(() => {});
          throw error;
        }
        await rm(trashDir, { recursive: true, force: true }).catch(() => {});
      }
    } else {
      await rename(stageDir, targetDir);
    }
  } catch (error) {
    await rm(stageDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }

  let enabledByCli = false;
  if (isGlobal && options.enablePlugin !== false && options.skipAgyCli !== true) {
    const res = spawnAgySync(['plugin', 'enable', PLUGIN_NAME], { platform });
    if (res.status === 0) {
      enabledByCli = true;
    } else {
      log(
        `[info] Could not auto-enable via "agy plugin enable ${PLUGIN_NAME}". You can enable it in Antigravity Desktop: Customizations -> Installed -> Search Optimizer.`,
      );
    }
  }

  const legacyDir = join(dirname(targetDir), LEGACY_PLUGIN_NAME);
  const legacyDetected = isGlobal && existsSync(legacyDir);

  log(`Installed ${PLUGIN_NAME} (${copiedFiles.length} files) -> ${targetDir}`);
  if (enabledByCli) {
    log(`Enabled plugin via agy CLI: ${PLUGIN_NAME}`);
  }
  if (legacyDetected) {
    log(
      `[warning] Legacy plugin "${LEGACY_PLUGIN_NAME}" detected at ${legacyDir}. Disable or uninstall it to prevent dual-plugin conflicts.`,
    );
  }

  return {
    targetDir,
    copiedFiles,
    enabledByCli,
    legacyDetected,
  };
}

export async function uninstallPlugin(options = {}) {
  const sourceRoot = resolve(options.sourceDir ?? REPO_ROOT);
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const { dir: targetDir, isGlobal } = resolveTargetDir(options, env, platform);
  const log = options.quiet ? () => {} : (options.log ?? console.log);

  if (!existsSync(targetDir)) {
    log(`${PLUGIN_NAME} is not installed at ${targetDir}`);
    return { targetDir, removed: false };
  }

  await assertSafeTargetDir(targetDir, sourceRoot, platform, { allowSelfInstalled: true });

  if (isGlobal && options.skipAgyCli !== true) {
    spawnAgySync(['plugin', 'disable', PLUGIN_NAME], { platform });
  }

  const trashDir = join(dirname(targetDir), `.${PLUGIN_NAME}.trash-${randomUUID()}`);
  try {
    await rename(targetDir, trashDir);
    await rm(trashDir, { recursive: true, force: true });
  } catch {
    await rm(targetDir, { recursive: true, force: true });
  }

  log(`Uninstalled ${PLUGIN_NAME} from ${targetDir}`);
  log(
    `Note: Saved settings remain at ${defaultSettingsFilePath(env, platform)} (delete manually if desired).`,
  );
  return { targetDir, removed: true };
}

export async function runDoctor(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const { dir: targetDir, isGlobal } = resolveTargetDir(options, env, platform);
  const log = options.quiet ? () => {} : (options.log ?? console.log);

  const checks = [];
  let hasErrors = false;

  const nodeMajor = Number.parseInt(process.versions.node.split('.')[0] ?? '0', 10);
  const nodeOk = nodeMajor >= MIN_NODE_MAJOR && typeof globalThis.WebSocket === 'function';
  checks.push({
    name: 'node',
    ok: nodeOk,
    detail: `Node.js ${process.versions.node} (requires >= ${MIN_NODE_MAJOR} with global WebSocket)`,
  });
  if (!nodeOk) {
    hasErrors = true;
  }

  const missingFiles = RUNTIME_FILES.filter((rel) => !existsSync(join(targetDir, rel)));
  const filesOk = missingFiles.length === 0;
  checks.push({
    name: 'files',
    ok: filesOk,
    detail: filesOk
      ? `All ${RUNTIME_FILES.length} runtime files present at ${targetDir}`
      : `Missing runtime files at ${targetDir}: ${missingFiles.join(', ')}`,
  });
  if (!filesOk) {
    hasErrors = true;
  }

  const settingsPath = defaultSettingsFilePath(env, platform);
  if (existsSync(settingsPath)) {
    try {
      const parsed = JSON.parse(await readFile(settingsPath, 'utf8'));
      const validObj = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);
      checks.push({
        name: 'settings',
        ok: validObj,
        detail: validObj
          ? `Settings JSON valid (${settingsPath})`
          : `Settings file root is not a JSON object (${settingsPath})`,
      });
      if (!validObj) {
        hasErrors = true;
      }
    } catch (error) {
      checks.push({
        name: 'settings',
        ok: false,
        detail: `Settings file corrupted (${settingsPath}): ${error.message}`,
      });
      hasErrors = true;
    }
  } else {
    checks.push({
      name: 'settings',
      ok: true,
      detail: `Settings file not created yet (defaults will be used: ${settingsPath})`,
    });
  }

  const portFile = defaultDevToolsPortFile(env, platform);
  if (existsSync(portFile)) {
    try {
      const firstLine = (await readFile(portFile, 'utf8')).split(/\r?\n/, 1)[0]?.trim() ?? '';
      const port = Number.parseInt(firstLine, 10);
      const validPort = /^\d{1,5}$/.test(firstLine) && port >= 1 && port <= 65535;
      checks.push({
        name: 'cdp-port',
        ok: validPort,
        warn: !validPort,
        detail: validPort
          ? `Antigravity DevToolsActivePort found (port ${port})`
          : `Invalid DevToolsActivePort value in ${portFile}`,
      });
    } catch (error) {
      checks.push({
        name: 'cdp-port',
        ok: false,
        warn: true,
        detail: `Could not read ${portFile}: ${error.message}`,
      });
    }
  } else {
    checks.push({
      name: 'cdp-port',
      ok: true,
      warn: true,
      detail: `DevToolsActivePort not found (${portFile}); start Antigravity Desktop with remote debugging enabled`,
    });
  }

  if (isGlobal) {
    const legacyDir = join(dirname(targetDir), LEGACY_PLUGIN_NAME);
    if (existsSync(legacyDir)) {
      checks.push({
        name: 'legacy-conflict',
        ok: true,
        warn: true,
        detail: `Legacy plugin "${LEGACY_PLUGIN_NAME}" still exists at ${legacyDir}; remove or disable it to avoid conflicts`,
      });
    }
  }

  if (filesOk && options.skipAgyCli !== true) {
    const res = spawnAgySync(['plugin', 'validate', '--strict', targetDir], { platform });
    if (res.error?.code === 'ENOENT') {
      checks.push({
        name: 'agy-validate',
        ok: true,
        warn: true,
        detail: '"agy" CLI not found in PATH; skipped strict plugin validation',
      });
    } else if (res.status === 0) {
      checks.push({
        name: 'agy-validate',
        ok: true,
        detail: 'agy plugin validate --strict passed',
      });
    } else {
      checks.push({
        name: 'agy-validate',
        ok: false,
        detail: `agy plugin validate --strict failed: ${(res.stderr || res.stdout || '').trim()}`,
      });
      hasErrors = true;
    }
  }

  for (const check of checks) {
    const icon = !check.ok ? 'FAIL' : check.warn ? 'WARN' : 'OK';
    log(`[${icon}] ${check.name}: ${check.detail}`);
  }

  return { ok: !hasErrors, targetDir, checks };
}

function printHelp() {
  console.log(`Usage: node scripts/install.mjs <command> [options]

Commands:
  install     Install ${PLUGIN_NAME} into Antigravity plugins directory (default)
  update      Update an existing installation cleanly
  uninstall   Disable and remove ${PLUGIN_NAME}
  doctor      Verify runtime files, Node version, settings, CDP port, and validation

Options:
  --target <dir>     Install/manage at an explicit plugin directory
  --project [dir]    Install into <dir>/.agents/plugins/${PLUGIN_NAME}
  --from <dir>       Copy plugin files from an explicit source directory
  --no-enable        Skip running "agy plugin enable ${PLUGIN_NAME}"
  -q, --quiet        Suppress informational output
  -h, --help         Show this help message`);
}

function isDirectRun() {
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
    if (basename(invoked) !== 'install.mjs') {
      return false;
    }
    return normalizeComparePath(current) === normalizeComparePath(invoked);
  } catch {
    return false;
  }
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.command === 'help') {
    printHelp();
    return;
  }
  if (parsed.command === 'install' || parsed.command === 'update') {
    await installPlugin(parsed);
    return;
  }
  if (parsed.command === 'uninstall') {
    await uninstallPlugin(parsed);
    return;
  }
  if (parsed.command === 'doctor') {
    const result = await runDoctor(parsed);
    if (!result.ok) {
      process.exitCode = 1;
    }
  }
}

if (isDirectRun()) {
  main().catch((error) => {
    console.error(`[${PLUGIN_NAME}] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
