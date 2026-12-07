import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';

// @ts-expect-error ESM script module without .d.ts
import * as installer from '../scripts/install.mjs';

interface ParsedInstallerArgs {
  command: string;
  targetDir: string | null;
  projectDir: string | null;
  sourceDir: string | null;
  enablePlugin: boolean;
  quiet: boolean;
}

interface DoctorResult {
  ok: boolean;
  targetDir: string;
  checks: Array<{ name: string; ok: boolean; warn?: boolean; detail: string }>;
}

const api = installer as {
  PLUGIN_NAME: string;
  LEGACY_PLUGIN_NAME: string;
  RUNTIME_FILES: readonly string[];
  REPO_ROOT: string;
  parseArgs(argv: string[]): ParsedInstallerArgs;
  installPlugin(options?: Record<string, unknown>): Promise<{
    targetDir: string;
    copiedFiles: string[];
    enabledByCli: boolean;
    legacyDetected: boolean;
  }>;
  uninstallPlugin(options?: Record<string, unknown>): Promise<{
    targetDir: string;
    removed: boolean;
  }>;
  runDoctor(options?: Record<string, unknown>): Promise<DoctorResult>;
};

describe('cross-platform installer', () => {
  it('parses subcommands and flags cleanly', () => {
    const def = api.parseArgs([]);
    assert.equal(def.command, 'install');
    assert.equal(def.enablePlugin, true);

    const doc = api.parseArgs(['status', '--target', '/tmp/custom', '--quiet']);
    assert.equal(doc.command, 'doctor');
    assert.equal(doc.targetDir, resolve('/tmp/custom'));
    assert.equal(doc.quiet, true);

    const proj = api.parseArgs(['update', '--project', '/tmp/work', '--no-enable']);
    assert.equal(proj.command, 'update');
    assert.equal(proj.projectDir, resolve('/tmp/work'));
    assert.equal(proj.enablePlugin, false);

    assert.throws(() => api.parseArgs(['--unknown-flag']));
    assert.throws(() => api.parseArgs(['--target']));
  });

  it('installs allowlist files, upgrades idempotently, runs doctor, and uninstalls cleanly', async () => {
    const sandbox = await mkdtemp(join(tmpdir(), 'agy-so-install-'));
    try {
      const fakeHome = join(sandbox, 'home');
      const env = { HOME: fakeHome, USERPROFILE: fakeHome };
      const targetDir = join(fakeHome, '.gemini', 'config', 'plugins', api.PLUGIN_NAME);

      const first = await api.installPlugin({
        env,
        quiet: true,
        skipAgyCli: true,
        sourceDir: api.REPO_ROOT,
      });

      assert.equal(first.targetDir, targetDir);
      for (const rel of api.RUNTIME_FILES) {
        assert.equal(existsSync(join(targetDir, rel)), true, `expected ${rel} to be installed`);
      }
      assert.equal(existsSync(join(targetDir, 'src')), false);
      assert.equal(existsSync(join(targetDir, 'package.json')), false);

      // Upgrade over existing installation should succeed cleanly.
      const second = await api.installPlugin({
        env,
        quiet: true,
        skipAgyCli: true,
        sourceDir: api.REPO_ROOT,
      });
      assert.equal(second.targetDir, targetDir);

      // Simulate legacy plugin presence and verify doctor reports warning.
      const legacyDir = join(fakeHome, '.gemini', 'config', 'plugins', api.LEGACY_PLUGIN_NAME);
      await mkdir(legacyDir, { recursive: true });

      const doctor = await api.runDoctor({
        env,
        quiet: true,
        skipAgyCli: true,
      });
      assert.equal(doctor.ok, true);
      assert.ok(doctor.checks.some((c) => c.name === 'legacy-conflict' && c.warn === true));

      // Corrupted settings should make doctor fail.
      const settingsDir = join(fakeHome, '.gemini', 'antigravity', 'plugin_data', api.PLUGIN_NAME);
      await mkdir(settingsDir, { recursive: true });
      await writeFile(join(settingsDir, 'settings.json'), '{broken', 'utf8');
      const doctorCorrupt = await api.runDoctor({
        env,
        quiet: true,
        skipAgyCli: true,
      });
      assert.equal(doctorCorrupt.ok, false);
      assert.ok(doctorCorrupt.checks.some((c) => c.name === 'settings' && c.ok === false));

      // Uninstall removes plugin dir but preserves settings file.
      const removed = await api.uninstallPlugin({
        env,
        quiet: true,
        skipAgyCli: true,
        sourceDir: api.REPO_ROOT,
      });
      assert.equal(removed.removed, true);
      assert.equal(existsSync(targetDir), false);
      assert.equal(existsSync(join(settingsDir, 'settings.json')), true);
    } finally {
      await rm(sandbox, { recursive: true, force: true });
    }
  });

  it('refuses unsafe overwrite targets', async () => {
    const sandbox = await mkdtemp(join(tmpdir(), 'agy-so-unsafe-'));
    try {
      const randomDir = join(sandbox, 'non-empty');
      await mkdir(randomDir, { recursive: true });
      await writeFile(join(randomDir, 'notes.txt'), 'keep me', 'utf8');
      await assert.rejects(() =>
        api.installPlugin({
          targetDir: randomDir,
          quiet: true,
          skipAgyCli: true,
          sourceDir: api.REPO_ROOT,
        }),
      );

      const foreignPlugin = join(sandbox, 'foreign');
      await mkdir(foreignPlugin, { recursive: true });
      await writeFile(
        join(foreignPlugin, 'plugin.json'),
        JSON.stringify({ name: 'other-plugin' }),
        'utf8',
      );
      await assert.rejects(() =>
        api.installPlugin({
          targetDir: foreignPlugin,
          quiet: true,
          skipAgyCli: true,
          sourceDir: api.REPO_ROOT,
        }),
      );

      // Refuses overwriting source repo itself.
      await assert.rejects(() =>
        api.installPlugin({
          targetDir: api.REPO_ROOT,
          quiet: true,
          skipAgyCli: true,
          sourceDir: api.REPO_ROOT,
        }),
      );
    } finally {
      await rm(sandbox, { recursive: true, force: true });
    }
  });
});
