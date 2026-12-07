import { spawnSync } from 'node:child_process';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const TEST_DIR = join(ROOT, 'test');
const OUT_DIR = join(ROOT, '.test-dist');

async function run() {
  const entries = (await readdir(TEST_DIR))
    .filter((name) => name.endsWith('.test.ts'))
    .sort()
    .map((name) => join(TEST_DIR, name));

  if (entries.length === 0) {
    console.log('[test] No *.test.ts files found.');
    return;
  }

  await rm(OUT_DIR, { recursive: true, force: true });
  await mkdir(OUT_DIR, { recursive: true });

  const builtFiles = [];
  for (const entry of entries) {
    const outFile = join(OUT_DIR, `${basename(entry, '.ts')}.mjs`);
    await esbuild.build({
      entryPoints: [entry],
      outfile: outFile,
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: 'node20',
      sourcemap: 'inline',
      packages: 'external',
    });
    builtFiles.push(outFile);
  }

  const result = spawnSync(process.execPath, ['--test', ...builtFiles], {
    cwd: ROOT,
    stdio: 'inherit',
  });

  if (result.error) {
    throw result.error;
  }
  process.exit(result.status ?? 1);
}

run().catch((error) => {
  console.error('[test] failed:', error);
  process.exit(1);
});
