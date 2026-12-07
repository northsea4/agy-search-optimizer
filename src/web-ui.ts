import { timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { SettingsCorruptionError, SettingsValidationError } from './settings.js';
import type { CdpHostStatus, SearchOptimizerSettings } from './types.js';

const MAX_BODY_BYTES = 4096;

export class HttpError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'HttpError';
    this.statusCode = statusCode;
  }
}

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function findPreloadJs(
  options: {
    env?: NodeJS.ProcessEnv;
    home?: string;
  } = {},
): Promise<string> {
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const candidates: string[] = [];

  const appDataDir = env.ANTIGRAVITY_APP_DATA_DIR?.trim();
  if (appDataDir) {
    candidates.push(join(appDataDir, 'lib', 'node_modules', 'sidecar_sdk', 'preload.js'));
  }
  candidates.push(
    join(home, '.gemini', 'antigravity', 'lib', 'node_modules', 'sidecar_sdk', 'preload.js'),
  );

  for (const candidate of candidates) {
    try {
      return await readFile(candidate, 'utf8');
    } catch {
      // Try next candidate.
    }
  }
  return '';
}

export function isAuthorized(
  url: URL,
  headers: IncomingHttpHeaders,
  expectedToken: string,
): boolean {
  const cleanExpected = expectedToken.trim();
  if (!cleanExpected) {
    return false;
  }

  const headerValue = headers['x-sidecar-token'];
  const rawHeader = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  const provided = (rawHeader ?? url.searchParams.get('token') ?? '').trim();
  if (!provided) {
    return false;
  }

  const expectedBuf = Buffer.from(cleanExpected, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, providedBuf);
}

export function readJsonBody(
  req: IncomingMessage,
  maxBytes: number = MAX_BODY_BYTES,
): Promise<unknown> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const fail = (err: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      req.removeListener('data', onData);
      req.removeListener('end', onEnd);
      req.removeListener('error', onError);
      rejectBody(err);
    };

    const onData = (chunk: Buffer | string): void => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        req.resume();
        fail(new HttpError(413, `Request body exceeds ${maxBytes} bytes.`));
        return;
      }
      chunks.push(buf);
    };

    const onEnd = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) {
        rejectBody(new HttpError(400, 'Request body is empty.'));
        return;
      }
      try {
        resolveBody(JSON.parse(text));
      } catch {
        rejectBody(new HttpError(400, 'Invalid JSON body.'));
      }
    };

    const onError = (error: Error): void => {
      fail(new HttpError(400, error.message || 'Failed to read request body.'));
    };

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
  });
}

export function renderSettingsHtml(options: { version: string }): string {
  const safeVersion = escapeHtml(options.version);
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Search Optimizer</title>
  <script src="/preload.js"></script>
  <style>
    :root {
      color-scheme: light dark;
    }
    * {
      box-sizing: border-box;
    }
    body {
      margin: 0;
      padding: 16px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-size: 13px;
      line-height: 1.5;
      background: var(--background, #18181b);
      color: var(--foreground, #f4f4f5);
    }
    .container {
      max-width: 560px;
      margin: 0 auto;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .title {
      font-size: 15px;
      font-weight: 600;
      margin: 0;
    }
    .version {
      font-size: 11px;
      color: var(--muted-foreground, #a1a1aa);
      padding: 2px 7px;
      border-radius: 999px;
      border: 1px solid var(--border, rgba(128, 128, 128, 0.25));
    }
    .card {
      background: var(--card, rgba(128, 128, 128, 0.08));
      border: 1px solid var(--border, rgba(128, 128, 128, 0.24));
      border-radius: 10px;
      padding: 12px 14px;
    }
    .status-row {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 12px;
    }
    .dot {
      width: 8px;
      height: 8px;
      border-radius: 999px;
      background: #71717a;
      flex-shrink: 0;
    }
    .dot.ok {
      background: #22c55e;
    }
    .dot.warn {
      background: #f59e0b;
    }
    .dot.err {
      background: #ef4444;
    }
    .alert {
      display: none;
      margin-top: 8px;
      padding: 8px 10px;
      border-radius: 8px;
      font-size: 12px;
      background: rgba(239, 68, 68, 0.14);
      border: 1px solid rgba(239, 68, 68, 0.35);
      color: var(--foreground, #f4f4f5);
      word-break: break-word;
    }
    .alert.visible {
      display: block;
    }
    .group-title {
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: var(--muted-foreground, #a1a1aa);
      margin: 0 0 8px 0;
    }
    .row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 8px 0;
      border-top: 1px solid var(--border, rgba(128, 128, 128, 0.16));
    }
    .row:first-of-type {
      border-top: none;
      padding-top: 2px;
    }
    .row:last-of-type {
      padding-bottom: 2px;
    }
    .row.dimmed {
      opacity: 0.5;
    }
    .row-info {
      min-width: 0;
    }
    .row-label {
      font-weight: 500;
    }
    .row-desc {
      font-size: 11.5px;
      color: var(--muted-foreground, #a1a1aa);
    }
    .switch {
      position: relative;
      display: inline-block;
      width: 36px;
      height: 20px;
      flex-shrink: 0;
    }
    .switch input {
      opacity: 0;
      width: 0;
      height: 0;
    }
    .slider {
      position: absolute;
      inset: 0;
      cursor: pointer;
      border-radius: 999px;
      background: var(--secondary, rgba(128, 128, 128, 0.35));
      transition: background-color 140ms ease;
    }
    .slider::before {
      content: "";
      position: absolute;
      width: 14px;
      height: 14px;
      left: 3px;
      top: 3px;
      border-radius: 50%;
      background: var(--background, #fff);
      transition: transform 140ms ease;
    }
    .switch input:checked + .slider {
      background: var(--primary, #3b82f6);
    }
    .switch input:checked + .slider::before {
      transform: translateX(16px);
    }
    .switch input:disabled + .slider {
      cursor: not-allowed;
      opacity: 0.55;
    }
    .footer-note {
      font-size: 11.5px;
      color: var(--muted-foreground, #a1a1aa);
      margin: 0;
    }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1 class="title">Search Optimizer</h1>
      <span class="version">v${safeVersion}</span>
    </div>

    <div class="card">
      <div class="status-row">
        <span id="status-dot" class="dot"></span>
        <span id="status-text">正在连接 Antigravity 窗口…</span>
      </div>
      <div id="error-alert" class="alert" role="alert"></div>
    </div>

    <div class="card">
      <p class="group-title">通用设置</p>
      <div class="row">
        <div class="row-info">
          <div class="row-label">启用顶部搜索类型标签栏</div>
          <div class="row-desc">将搜索弹窗的类型下拉框替换为顶部独立横向标签栏</div>
        </div>
        <label class="switch">
          <input type="checkbox" data-setting="enabled" />
          <span class="slider"></span>
        </label>
      </div>
      <div class="row" data-requires="enabled">
        <div class="row-info">
          <div class="row-label">显示快捷键与序号提示</div>
          <div class="row-desc">在标签上显示数字序号角标与右侧快捷键提示</div>
        </div>
        <label class="switch">
          <input type="checkbox" data-setting="showShortcutHints" />
          <span class="slider"></span>
        </label>
      </div>
    </div>

    <div class="card">
      <p class="group-title">快捷键</p>
      <div class="row" data-requires="enabled">
        <div class="row-info">
          <div class="row-label">启用快捷键切换</div>
          <div class="row-desc">在搜索弹窗聚焦时通过键盘快速切换搜索类型</div>
        </div>
        <label class="switch">
          <input type="checkbox" data-setting="shortcutsEnabled" />
          <span class="slider"></span>
        </label>
      </div>
      <div class="row" data-requires="shortcuts">
        <div class="row-info">
          <div class="row-label"><span class="mod-key">Alt</span> + ← / → 左右循环切换</div>
          <div class="row-desc">按左右方向键依次切换上一个或下一个搜索类型</div>
        </div>
        <label class="switch">
          <input type="checkbox" data-setting="shortcutAltArrows" />
          <span class="slider"></span>
        </label>
      </div>
      <div class="row" data-requires="shortcuts">
        <div class="row-info">
          <div class="row-label"><span class="mod-key">Alt</span> + 数字键按序号直达</div>
          <div class="row-desc">按物理数字键 1~4（开启代码搜索时为 1~5）直达对应类型，兼容 macOS Option 组合键</div>
        </div>
        <label class="switch">
          <input type="checkbox" data-setting="shortcutAltNumbers" />
          <span class="slider"></span>
        </label>
      </div>
      <div class="row" data-requires="shortcuts">
        <div class="row-info">
          <div class="row-label">Tab / Shift + Tab 轮换</div>
          <div class="row-desc">正向或反向循环切换搜索类型，自动跳过输入法组字状态</div>
        </div>
        <label class="switch">
          <input type="checkbox" data-setting="shortcutTab" />
          <span class="slider"></span>
        </label>
      </div>
    </div>

    <p class="footer-note">所有更改实时生效并同步至全部已连接窗口，无需重启。</p>
  </div>

  <script>
    (function() {
      const isMac = /mac/i.test(navigator.platform || navigator.userAgent || '');
      for (const el of document.querySelectorAll('.mod-key')) {
        el.textContent = isMac ? 'Option' : 'Alt';
      }

      const statusDot = document.getElementById('status-dot');
      const statusText = document.getElementById('status-text');
      const errorAlert = document.getElementById('error-alert');
      const inputs = Array.from(document.querySelectorAll('input[data-setting]'));
      const rows = Array.from(document.querySelectorAll('.row[data-requires]'));

      let currentSettings = {};
      let settingsLoadError = null;
      let savingCount = 0;

      function getToken() {
        if (window.__ANTIGRAVITY_SIDECAR_CONFIG__ && window.__ANTIGRAVITY_SIDECAR_CONFIG__.token) {
          return String(window.__ANTIGRAVITY_SIDECAR_CONFIG__.token);
        }
        const search = window.__ANTIGRAVITY_SIDECAR_SEARCH__ || window.location.search || '';
        const params = new URLSearchParams(search);
        return params.get('token') || '';
      }

      function authHeaders(extra) {
        const headers = Object.assign({}, extra || {});
        const token = getToken();
        if (token) {
          headers['x-sidecar-token'] = token;
        }
        return headers;
      }

      function applyUiState() {
        const locked = savingCount > 0 || Boolean(settingsLoadError);
        const enabled = Boolean(currentSettings.enabled);
        const shortcuts = enabled && Boolean(currentSettings.shortcutsEnabled);

        for (const input of inputs) {
          const key = input.dataset.setting;
          input.checked = Boolean(currentSettings[key]);
          const row = input.closest('.row');
          const req = row ? row.dataset.requires : '';
          let reqDisabled = false;
          if (req === 'enabled') reqDisabled = !enabled;
          if (req === 'shortcuts') reqDisabled = !shortcuts;
          input.disabled = locked || reqDisabled;
        }

        for (const row of rows) {
          const req = row.dataset.requires;
          const dim = (req === 'enabled' && !enabled) || (req === 'shortcuts' && !shortcuts);
          row.classList.toggle('dimmed', dim);
        }
      }

      function renderStatus(data) {
        currentSettings = data.settings || currentSettings;
        settingsLoadError = data.settingsLoadError || null;

        statusDot.className = 'dot';
        if (settingsLoadError) {
          statusDot.classList.add('err');
          statusText.textContent = '配置文件读取异常（已保护原文件，暂停写入）';
          errorAlert.textContent = settingsLoadError;
          errorAlert.classList.add('visible');
        } else if (data.attachedTargets > 0 && !data.lastError) {
          statusDot.classList.add('ok');
          statusText.textContent = '已连接 ' + data.attachedTargets + ' 个 Antigravity 窗口' + (data.port ? ' (CDP :' + data.port + ')' : '');
          errorAlert.classList.remove('visible');
          errorAlert.textContent = '';
        } else if (data.attachedTargets > 0 && data.lastError) {
          statusDot.classList.add('warn');
          statusText.textContent = '已连接 ' + data.attachedTargets + ' 个窗口（部分窗口异常）';
          errorAlert.textContent = data.lastError;
          errorAlert.classList.add('visible');
        } else {
          statusDot.classList.add('warn');
          statusText.textContent = '等待附着 Antigravity 窗口…';
          if (data.lastError) {
            errorAlert.textContent = data.lastError;
            errorAlert.classList.add('visible');
          } else {
            errorAlert.classList.remove('visible');
            errorAlert.textContent = '';
          }
        }

        applyUiState();
      }

      async function pollStatus() {
        if (savingCount > 0) return;
        try {
          const res = await fetch('/api/status', { headers: authHeaders() });
          if (!res.ok) {
            throw new Error('HTTP ' + res.status);
          }
          const data = await res.json();
          if (savingCount === 0) {
            renderStatus(data);
          }
        } catch (err) {
          statusDot.className = 'dot err';
          statusText.textContent = '无法获取 Sidecar 状态';
          errorAlert.textContent = err && err.message ? err.message : String(err);
          errorAlert.classList.add('visible');
        }
      }

      for (const input of inputs) {
        input.addEventListener('change', async () => {
          const key = input.dataset.setting;
          const nextValue = input.checked;
          const prevSettings = Object.assign({}, currentSettings);
          currentSettings = Object.assign({}, currentSettings, { [key]: nextValue });
          savingCount += 1;
          applyUiState();

          try {
            const res = await fetch('/api/settings', {
              method: 'POST',
              headers: authHeaders({ 'Content-Type': 'application/json' }),
              body: JSON.stringify({ [key]: nextValue }),
            });
            const payload = await res.json().catch(() => ({}));
            if (!res.ok) {
              throw new Error(payload.error || 'HTTP ' + res.status);
            }
            if (payload.settings) {
              currentSettings = payload.settings;
            }
            errorAlert.classList.remove('visible');
            errorAlert.textContent = '';
          } catch (err) {
            currentSettings = prevSettings;
            errorAlert.textContent = err && err.message ? err.message : String(err);
            errorAlert.classList.add('visible');
          } finally {
            savingCount = Math.max(0, savingCount - 1);
            applyUiState();
          }
        });
      }

      void pollStatus();
      setInterval(() => { void pollStatus(); }, 3000);
    })();
  </script>
</body>
</html>
`;
}

export interface WebUiServerOptions {
  readonly version: string;
  readonly getStatus: () => CdpHostStatus;
  readonly onPatchSettings: (patch: unknown) => Promise<SearchOptimizerSettings>;
  readonly port?: number;
  readonly token?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly home?: string;
  readonly preloadJs?: string;
}

export interface WebUiServer {
  readonly port: number;
  close(): Promise<void>;
}

function sendHeaders(
  res: ServerResponse,
  statusCode: number,
  contentType: string,
  extra: Record<string, string> = {},
): void {
  res.writeHead(statusCode, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...extra,
  });
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  sendHeaders(res, statusCode, 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

function parseEnvPort(raw: string | undefined): number | null {
  const trimmed = raw?.trim() ?? '';
  if (!/^\d{1,5}$/.test(trimmed)) {
    return null;
  }
  const value = Number.parseInt(trimmed, 10);
  if (value < 1 || value > 65535) {
    return null;
  }
  return value;
}

export async function startWebUiServer(options: WebUiServerOptions): Promise<WebUiServer> {
  const env = options.env ?? process.env;
  const resolvedPort =
    options.port !== undefined ? options.port : parseEnvPort(env.ANTIGRAVITY_SIDECAR_WEB_PORT);

  if (
    resolvedPort === null ||
    !Number.isInteger(resolvedPort) ||
    resolvedPort < 0 ||
    resolvedPort > 65535
  ) {
    return {
      port: 0,
      async close(): Promise<void> {},
    };
  }

  const token = (options.token ?? env.ANTIGRAVITY_SIDECAR_UI_TOKEN ?? '').trim();
  const preloadJs =
    options.preloadJs !== undefined
      ? options.preloadJs
      : await findPreloadJs({ env, home: options.home });
  const html = renderSettingsHtml({ version: options.version });

  const server = createServer((req, res) => {
    void handleRequest(req, res).catch((error) => {
      if (!res.headersSent) {
        const message = error instanceof Error ? error.message : 'Internal server error';
        sendJson(res, 500, { error: message });
      } else if (!res.writableEnded) {
        res.end();
      }
    });
  });

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://127.0.0.1');
    } catch {
      sendJson(res, 400, { error: 'Malformed request URL' });
      return;
    }

    const method = (req.method ?? 'GET').toUpperCase();

    if (method === 'GET' && url.pathname === '/preload.js') {
      sendHeaders(res, 200, 'application/javascript; charset=utf-8');
      res.end(preloadJs);
      return;
    }

    if (method === 'GET' && url.pathname === '/') {
      sendHeaders(res, 200, 'text/html; charset=utf-8', {
        'Content-Security-Policy':
          "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'",
      });
      res.end(html);
      return;
    }

    if (url.pathname === '/api/status' || url.pathname === '/api/settings') {
      if (!isAuthorized(url, req.headers, token)) {
        sendJson(res, 401, { error: 'unauthorized' });
        return;
      }

      if (method === 'GET' && url.pathname === '/api/status') {
        const status = options.getStatus();
        sendJson(res, 200, { version: options.version, ...status });
        return;
      }

      if (method === 'POST' && url.pathname === '/api/settings') {
        try {
          const body = await readJsonBody(req, MAX_BODY_BYTES);
          const saved = await options.onPatchSettings(body);
          sendJson(res, 200, { ok: true, settings: saved });
        } catch (error) {
          if (error instanceof HttpError) {
            sendJson(res, error.statusCode, { error: error.message });
            return;
          }
          if (error instanceof SettingsValidationError) {
            sendJson(res, 400, { error: error.message });
            return;
          }
          if (error instanceof SettingsCorruptionError) {
            sendJson(res, 409, { error: error.message });
            return;
          }
          const message = error instanceof Error ? error.message : String(error);
          sendJson(res, 500, { error: message });
        }
        return;
      }

      sendJson(res, 405, { error: 'method not allowed' });
      return;
    }

    sendHeaders(res, 404, 'text/plain; charset=utf-8');
    res.end('Not Found');
  }

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(resolvedPort, '127.0.0.1', () => {
      server.removeListener('error', rejectListen);
      resolveListen();
    });
  });

  const address = server.address() as AddressInfo | null;
  const boundPort = address?.port ?? resolvedPort;

  return {
    port: boundPort,
    close(): Promise<void> {
      return new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
        server.closeAllConnections?.();
      });
    },
  };
}
