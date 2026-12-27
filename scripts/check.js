import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

let failed = false;
for (const dir of ['src', 'scripts', 'test']) {
  let files = [];
  try { files = readdirSync(dir); } catch { continue; }
  for (const file of files) {
    if (!file.endsWith('.js')) continue;
    const result = spawnSync(process.execPath, ['--check', join(dir, file)], { stdio: 'inherit' });
    if (result.status !== 0) failed = true;
  }
}
process.exit(failed ? 1 : 0);
