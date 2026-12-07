import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createSettingsStore } from '../src/settings.js';
import type { CdpHostStatus } from '../src/types.js';
import { escapeHtml, isAuthorized, startWebUiServer } from '../src/web-ui.js';

describe('web-ui server', () => {
  it('validates authorization tokens with constant-time comparison', () => {
    const urlNoQuery = new URL('http://127.0.0.1/api/status');
    const urlGoodQuery = new URL('http://127.0.0.1/api/status?token=secret-token');
    const urlBadQuery = new URL('http://127.0.0.1/api/status?token=secret-toke');

    assert.equal(isAuthorized(urlNoQuery, {}, ''), false);
    assert.equal(isAuthorized(urlNoQuery, { 'x-sidecar-token': 'secret-token' }, ''), false);
    assert.equal(isAuthorized(urlNoQuery, { 'x-sidecar-token': 'wrong' }, 'secret-token'), false);
    assert.equal(
      isAuthorized(urlNoQuery, { 'x-sidecar-token': 'secret-token' }, 'secret-token'),
      true,
    );
    assert.equal(isAuthorized(urlGoodQuery, {}, 'secret-token'), true);
    assert.equal(isAuthorized(urlBadQuery, {}, 'secret-token'), false);
  });

  it('escapes HTML entities cleanly', () => {
    assert.equal(
      escapeHtml('<script>"alert(\'x\')&"</script>'),
      '&lt;script&gt;&quot;alert(&#39;x&#39;)&amp;&quot;&lt;/script&gt;',
    );
  });

  it('serves HTML, preload.js, authenticated status, and validated settings updates', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agy-so-webui-'));
    try {
      const store = await createSettingsStore({ dataDir: dir });
      const token = 'test-sidecar-token-123';
      const server = await startWebUiServer({
        version: '0.1.0-test',
        port: 0,
        token,
        preloadJs: 'window.__TEST_PRELOAD__ = true;',
        getStatus: (): CdpHostStatus => ({
          ok: true,
          portFile: join(dir, 'DevToolsActivePort'),
          port: 9222,
          attachedTargets: 1,
          lastError: null,
          settings: store.get(),
          settingsFile: store.filePath,
          settingsLoadError: store.getLoadError(),
        }),
        onPatchSettings: (patch) => store.set(patch),
      });

      try {
        const base = `http://127.0.0.1:${server.port}`;

        const htmlRes = await fetch(`${base}/`);
        assert.equal(htmlRes.status, 200);
        assert.match(htmlRes.headers.get('content-type') ?? '', /text\/html/);
        assert.equal(htmlRes.headers.get('cache-control'), 'no-store');
        assert.equal(htmlRes.headers.get('x-content-type-options'), 'nosniff');
        assert.ok(htmlRes.headers.get('content-security-policy'));
        const html = await htmlRes.text();
        assert.match(html, /Search Optimizer/);
        assert.match(html, /v0\.1\.0-test/);

        const preloadRes = await fetch(`${base}/preload.js`);
        assert.equal(preloadRes.status, 200);
        assert.equal(await preloadRes.text(), 'window.__TEST_PRELOAD__ = true;');

        // Unauthorized status call.
        const unauthRes = await fetch(`${base}/api/status`);
        assert.equal(unauthRes.status, 401);

        // Authorized via header.
        const statusRes = await fetch(`${base}/api/status`, {
          headers: { 'x-sidecar-token': token },
        });
        assert.equal(statusRes.status, 200);
        const statusBody = (await statusRes.json()) as {
          version: string;
          attachedTargets: number;
          settings: { shortcutTab: boolean };
        };
        assert.equal(statusBody.version, '0.1.0-test');
        assert.equal(statusBody.attachedTargets, 1);
        assert.equal(statusBody.settings.shortcutTab, true);

        // Invalid key -> 400.
        const badKeyRes = await fetch(`${base}/api/settings`, {
          method: 'POST',
          headers: {
            'x-sidecar-token': token,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ nonExistentKey: true }),
        });
        assert.equal(badKeyRes.status, 400);

        // Malformed JSON -> 400.
        const badJsonRes = await fetch(`${base}/api/settings`, {
          method: 'POST',
          headers: {
            'x-sidecar-token': token,
            'content-type': 'application/json',
          },
          body: '{broken',
        });
        assert.equal(badJsonRes.status, 400);

        // Oversized multi-byte UTF-8 body (> 4096 bytes) -> 413.
        const bigPayload = JSON.stringify({ enabled: true, pad: '中'.repeat(1600) });
        assert.ok(Buffer.byteLength(bigPayload, 'utf8') > 4096);
        const tooBigRes = await fetch(`${base}/api/settings`, {
          method: 'POST',
          headers: {
            'x-sidecar-token': token,
            'content-type': 'application/json',
          },
          body: bigPayload,
        });
        assert.equal(tooBigRes.status, 413);

        // Valid patch -> 200.
        const okPatchRes = await fetch(`${base}/api/settings`, {
          method: 'POST',
          headers: {
            'x-sidecar-token': token,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ shortcutTab: false }),
        });
        assert.equal(okPatchRes.status, 200);
        const patchBody = (await okPatchRes.json()) as {
          ok: boolean;
          settings: { shortcutTab: boolean };
        };
        assert.equal(patchBody.ok, true);
        assert.equal(patchBody.settings.shortcutTab, false);

        // Method not allowed -> 405, unknown route -> 404.
        const methodRes = await fetch(`${base}/api/status`, {
          method: 'DELETE',
          headers: { 'x-sidecar-token': token },
        });
        assert.equal(methodRes.status, 405);

        const notFoundRes = await fetch(`${base}/does-not-exist`);
        assert.equal(notFoundRes.status, 404);
      } finally {
        await server.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('returns 409 when settings file is corrupted', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agy-so-webui-corrupt-'));
    try {
      const filePath = join(dir, 'settings.json');
      await writeFile(filePath, '{bad json', 'utf8');
      const store = await createSettingsStore({ filePath });
      const token = 'corrupt-test-token';
      const server = await startWebUiServer({
        version: '0.1.0',
        port: 0,
        token,
        preloadJs: '',
        getStatus: (): CdpHostStatus => ({
          ok: false,
          portFile: join(dir, 'DevToolsActivePort'),
          port: null,
          attachedTargets: 0,
          lastError: null,
          settings: store.get(),
          settingsFile: store.filePath,
          settingsLoadError: store.getLoadError(),
        }),
        onPatchSettings: (patch) => store.set(patch),
      });

      try {
        const res = await fetch(`http://127.0.0.1:${server.port}/api/settings`, {
          method: 'POST',
          headers: {
            'x-sidecar-token': token,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ enabled: false }),
        });
        assert.equal(res.status, 409);
      } finally {
        await server.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
