import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  type CdpClient,
  connectCdp,
  createCdpHost,
  isHubTarget,
  isLoopbackWsUrl,
  parseDevToolsPort,
} from '../src/cdp-host.js';
import { createSettingsStore } from '../src/settings.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLIENT_BUNDLE_PATH = resolve(__dirname, '..', 'dist', 'client-ui.js');

function encodeWsTextFrame(text: string): Buffer {
  const payload = Buffer.from(text, 'utf8');
  if (payload.length < 126) {
    return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
  }
  const header = Buffer.alloc(4);
  header[0] = 0x81;
  header[1] = 126;
  header.writeUInt16BE(payload.length, 2);
  return Buffer.concat([header, payload]);
}

function decodeWsClientFrame(
  buf: Buffer,
): { opcode: number; text: string; consumed: number } | null {
  if (buf.length < 2) return null;
  const opcode = (buf[0] ?? 0) & 0x0f;
  const second = buf[1] ?? 0;
  const masked = (second & 0x80) !== 0;
  let len = second & 0x7f;
  let offset = 2;
  if (len === 126) {
    if (buf.length < 4) return null;
    len = buf.readUInt16BE(2);
    offset = 4;
  }
  const maskLen = masked ? 4 : 0;
  if (buf.length < offset + maskLen + len) return null;
  const maskKey = masked ? buf.subarray(offset, offset + 4) : null;
  offset += maskLen;
  const payload = Buffer.from(buf.subarray(offset, offset + len));
  if (maskKey) {
    for (let i = 0; i < payload.length; i += 1) {
      payload[i] = (payload[i] ?? 0) ^ (maskKey[i % 4] ?? 0);
    }
  }
  return { opcode, text: payload.toString('utf8'), consumed: offset + len };
}

describe('cdp-host helpers & WebSocket client', () => {
  it('validates DevTools ports, loopback WS URLs, and Hub targets', () => {
    assert.equal(parseDevToolsPort('9222\n/devtools/browser/abc'), 9222);
    assert.throws(() => parseDevToolsPort('0'));
    assert.throws(() => parseDevToolsPort('70000'));
    assert.throws(() => parseDevToolsPort('not-a-port'));

    assert.equal(isLoopbackWsUrl('ws://127.0.0.1:9222/devtools/page/1'), true);
    assert.equal(isLoopbackWsUrl('ws://localhost:9222/devtools/page/1'), true);
    assert.equal(isLoopbackWsUrl('ws://[::1]:9222/devtools/page/1'), true);
    assert.equal(isLoopbackWsUrl('ws://example.com:9222/devtools/page/1'), false);
    assert.equal(isLoopbackWsUrl('https://127.0.0.1:9222/'), false);

    assert.equal(
      isHubTarget({
        id: '1',
        type: 'page',
        title: 'Antigravity',
        url: 'https://127.0.0.1:44321/c/abc-123',
      }),
      true,
    );
    assert.equal(
      isHubTarget({
        id: '2',
        type: 'page',
        title: 'Workspace - Antigravity',
        url: 'https://localhost:44321/',
      }),
      true,
    );
    assert.equal(
      isHubTarget({
        id: '2b',
        type: 'page',
        title: 'Some conversation - Antigravity',
        url: 'http://127.0.0.1:58598/c/037d822a-9eb6?project=72d5662c',
      }),
      true,
    );
    assert.equal(
      isHubTarget({
        id: '2c',
        type: 'page',
        title: 'Antigravity',
        url: 'http://example.com/c/abc',
      }),
      false,
    );
    assert.equal(
      isHubTarget({
        id: '3',
        type: 'page',
        title: 'Antigravity',
        url: 'https://example.com/c/abc',
      }),
      false,
    );
    assert.equal(
      isHubTarget({
        id: '4',
        type: 'background_page',
        title: 'Antigravity',
        url: 'https://127.0.0.1:44321/',
      }),
      false,
    );
  });

  it('connectCdp communicates over real loopback WebSocket, handles RPC errors and timeouts', async () => {
    await assert.rejects(() => connectCdp('ws://example.com:9222/devtools/page/1'));

    const server = createServer();
    const upgradedSockets = new Set<import('node:stream').Duplex>();
    server.on('upgrade', (req, socket, head) => {
      upgradedSockets.add(socket);
      socket.on('close', () => {
        upgradedSockets.delete(socket);
      });
      const key = req.headers['sec-websocket-key'];
      if (typeof key !== 'string') {
        socket.destroy();
        return;
      }
      const accept = createHash('sha1')
        .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest('base64');
      socket.write(
        [
          'HTTP/1.1 101 Switching Protocols',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Accept: ${accept}`,
          '',
          '',
        ].join('\r\n'),
      );

      let buffer: Buffer = head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
      const processBuffer = (): void => {
        while (true) {
          const decoded = decodeWsClientFrame(buffer);
          if (!decoded) return;
          buffer = buffer.subarray(decoded.consumed);
          if (decoded.opcode === 0x8) {
            socket.end();
            return;
          }
          if (decoded.opcode !== 0x1) {
            continue;
          }
          const msg = JSON.parse(decoded.text) as { id: number; method: string };
          if (msg.method === 'Echo.ok') {
            socket.write(encodeWsTextFrame(JSON.stringify({ id: msg.id, result: { pong: true } })));
          } else if (msg.method === 'Echo.fail') {
            socket.write(
              encodeWsTextFrame(JSON.stringify({ id: msg.id, error: { message: 'boom' } })),
            );
          }
          // 'Echo.hang' intentionally does not reply to test RPC timeout.
        }
      };
      socket.on('data', (chunk: Buffer) => {
        buffer = Buffer.concat([buffer, chunk]);
        processBuffer();
      });
      if (buffer.length > 0) {
        processBuffer();
      }
    });

    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const { port } = server.address() as AddressInfo;

    try {
      const client = await connectCdp(`ws://127.0.0.1:${port}/devtools/page/test`, {
        openTimeoutMs: 2000,
        rpcTimeoutMs: 200,
      });
      try {
        assert.equal(client.isOpen, true);
        const res = await client.send<{ pong: boolean }>('Echo.ok');
        assert.equal(res.pong, true);

        await assert.rejects(() => client.send('Echo.fail'), /boom/);
        await assert.rejects(() => client.send('Echo.hang', {}, 120), /timeout/i);
      } finally {
        client.close();
      }
    } finally {
      for (const s of upgradedSockets) {
        s.destroy();
      }
      server.closeAllConnections?.();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

describe('cdp-host lifecycle', () => {
  it('attaches, broadcasts settings, re-injects when dead, cleans orphan scripts on eval error, and stops cleanly', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agy-so-cdphost-'));
    try {
      const portFile = join(dir, 'DevToolsActivePort');
      await writeFile(portFile, '9222\n/devtools/browser/test\n', 'utf8');
      const store = await createSettingsStore({ dataDir: dir });

      let targets = [
        {
          id: 'hub-1',
          type: 'page',
          title: 'Antigravity',
          url: 'https://127.0.0.1:44321/c/session-1',
          webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/hub-1',
        },
      ];

      const calls: Array<{ wsUrl: string; method: string; params: Record<string, unknown> }> = [];
      let probeAlive = true;
      let probeSettingsOverride: Record<string, unknown> | null = null;
      let failEvalOnce = false;
      let scriptSeq = 0;

      const makeFakeClient = (wsUrl: string): CdpClient => {
        let open = true;
        return {
          get isOpen() {
            return open;
          },
          async send<T = Record<string, unknown>>(
            method: string,
            params: Record<string, unknown> = {},
          ): Promise<T> {
            calls.push({ wsUrl, method, params });
            if (method === 'Page.addScriptToEvaluateOnNewDocument') {
              scriptSeq += 1;
              return { identifier: `script-id-${scriptSeq}` } as T;
            }
            if (method === 'Runtime.evaluate') {
              const expr = String(params.expression ?? '');
              if (expr.includes('document.readyState')) {
                return {
                  result: {
                    value: {
                      alive: probeAlive,
                      ready: true,
                      settings: probeSettingsOverride ?? { ...store.get() },
                    },
                  },
                } as T;
              }
              if (failEvalOnce) {
                failEvalOnce = false;
                return { exceptionDetails: { text: 'Simulated eval error' } } as T;
              }
              return {} as T;
            }
            return {} as T;
          },
          close() {
            open = false;
          },
        };
      };

      const host = createCdpHost({
        settingsStore: store,
        portFile,
        clientBundlePath: CLIENT_BUNDLE_PATH,
        fetchImpl: (async () =>
          ({
            ok: true,
            status: 200,
            async json() {
              return targets;
            },
          }) as Response) as typeof fetch,
        connectImpl: async (wsUrl) => makeFakeClient(wsUrl),
      });

      // First test orphan script cleanup when Runtime.evaluate fails on attach.
      failEvalOnce = true;
      await host.pollOnce();
      assert.equal(host.getStatus().attachedTargets, 0);
      assert.ok(host.getStatus().lastError?.includes('Simulated eval error'));
      assert.ok(
        calls.some(
          (c) =>
            c.method === 'Page.removeScriptToEvaluateOnNewDocument' &&
            c.params.identifier === 'script-id-1',
        ),
      );

      // Next poll succeeds and attaches hub-1.
      calls.length = 0;
      await host.pollOnce();
      assert.equal(host.getStatus().ok, true);
      assert.equal(host.getStatus().attachedTargets, 1);
      assert.ok(calls.some((c) => c.method === 'Page.addScriptToEvaluateOnNewDocument'));

      // Settings change broadcasts updateSettings AND refreshes Page.addScriptToEvaluateOnNewDocument.
      calls.length = 0;
      await store.set({ shortcutTab: false });
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(
        calls.some(
          (c) =>
            c.method === 'Page.addScriptToEvaluateOnNewDocument' &&
            String(c.params.source).includes('"shortcutTab":false'),
        ),
      );
      assert.ok(calls.some((c) => c.method === 'Page.removeScriptToEvaluateOnNewDocument'));
      assert.ok(
        calls.some(
          (c) =>
            c.method === 'Runtime.evaluate' &&
            String(c.params.expression).includes('updateSettings') &&
            String(c.params.expression).includes('"shortcutTab":false'),
        ),
      );

      // Probe returning alive:true with stale settings (e.g. post-reload desync) triggers resync.
      calls.length = 0;
      probeSettingsOverride = { ...store.get(), shortcutTab: true };
      await host.pollOnce();
      assert.ok(
        calls.some(
          (c) =>
            c.method === 'Runtime.evaluate' &&
            String(c.params.expression).includes('updateSettings') &&
            String(c.params.expression).includes('"shortcutTab":false'),
        ),
      );
      probeSettingsOverride = null;

      // Probe returning ready && !alive triggers re-injection.
      calls.length = 0;
      probeAlive = false;
      await host.pollOnce();
      assert.ok(
        calls.some(
          (c) =>
            c.method === 'Runtime.evaluate' &&
            String(c.params.expression).includes('__AGY_SEARCH_OPTIMIZER_BOOT__'),
        ),
      );
      probeAlive = true;

      // Origin change detaches old client and re-attaches cleanly.
      calls.length = 0;
      const firstTarget = targets[0];
      assert.ok(firstTarget);
      targets = [
        {
          ...firstTarget,
          url: 'https://127.0.0.1:44322/c/session-1',
        },
      ];
      await host.pollOnce();
      assert.ok(calls.some((c) => c.method === 'Page.removeScriptToEvaluateOnNewDocument'));
      assert.equal(host.getStatus().attachedTargets, 1);

      // Stop removes document scripts and calls dispose().
      calls.length = 0;
      await host.stop();
      assert.equal(host.getStatus().attachedTargets, 0);
      assert.ok(calls.some((c) => c.method === 'Page.removeScriptToEvaluateOnNewDocument'));
      assert.ok(
        calls.some(
          (c) =>
            c.method === 'Runtime.evaluate' && String(c.params.expression).includes('dispose?.()'),
        ),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('re-syncs immediately when settings change mid-attach', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agy-so-midattach-'));
    try {
      const portFile = join(dir, 'DevToolsActivePort');
      await writeFile(portFile, '9222\n', 'utf8');
      const store = await createSettingsStore({ dataDir: dir });

      const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
      let releaseConnect: () => void = () => {};
      let scriptSeq = 0;

      const host = createCdpHost({
        settingsStore: store,
        portFile,
        clientBundlePath: CLIENT_BUNDLE_PATH,
        fetchImpl: (async () =>
          ({
            ok: true,
            status: 200,
            async json() {
              return [
                {
                  id: 'hub-mid',
                  type: 'page',
                  title: 'Antigravity',
                  url: 'https://127.0.0.1:44321/c/mid',
                  webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/hub-mid',
                },
              ];
            },
          }) as Response) as typeof fetch,
        connectImpl: async () => {
          await new Promise<void>((resolveWait) => {
            releaseConnect = resolveWait;
          });
          let open = true;
          return {
            get isOpen() {
              return open;
            },
            async send<T = Record<string, unknown>>(
              method: string,
              params: Record<string, unknown> = {},
            ): Promise<T> {
              calls.push({ method, params });
              if (method === 'Page.addScriptToEvaluateOnNewDocument') {
                scriptSeq += 1;
                return { identifier: `mid-script-${scriptSeq}` } as T;
              }
              return {} as T;
            },
            close() {
              open = false;
            },
          };
        },
      });

      const pollPromise = host.pollOnce();
      await new Promise((r) => setTimeout(r, 15));
      await store.set({ shortcutAltArrows: false });
      releaseConnect();
      await pollPromise;

      assert.ok(
        calls.some(
          (c) =>
            c.method === 'Page.addScriptToEvaluateOnNewDocument' &&
            String(c.params.source).includes('"shortcutAltArrows":false'),
        ),
      );
      assert.ok(
        calls.some(
          (c) =>
            c.method === 'Runtime.evaluate' &&
            String(c.params.expression).includes('updateSettings') &&
            String(c.params.expression).includes('"shortcutAltArrows":false'),
        ),
      );

      await host.stop();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
