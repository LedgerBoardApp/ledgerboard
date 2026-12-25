import { execFile, execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { expect, test } from '@playwright/test';

const run = promisify(execFile);

test('the release smoke CLI opens the real built Pages shell and imports through Open your own', async () => {
  test.setTimeout(50_000);
  const temporary = await mkdtemp(path.join(tmpdir(), 'ledgerboard-pages-smoke-'));
  try {
    const site = path.join(temporary, 'site');
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const options = { maxBuffer: 4 * 1024 * 1024 };
    const built = await run(process.execPath, ['scripts/pages-site.js', '--output', site], options);
    expect(built.stdout).toContain('Pages artifact ready');
    expect(built.stdout).toContain(sha);

    const smoke = await run(process.execPath, [
      'scripts/check-pages-production.js', '--directory', site, '--expected-sha', sha, '--preview',
    ], options);
    expect(smoke.stdout).toContain('Pages production smoke passed');
    expect(smoke.stdout).toContain(`revision ${sha}`);
    expect(smoke.stdout).toContain('isolated browser contexts');
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
