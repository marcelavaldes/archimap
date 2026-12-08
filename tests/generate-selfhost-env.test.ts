/**
 * db/generate-selfhost-env.sh must not leave a .env behind when a secret fails
 * to generate.
 *
 * Found by /reviewPR on PR #10 (codex gpt-6.1-terra, steered pass): the values
 * were command substitutions inside `echo` arguments, which `set -e` does not
 * stop on, so a failing openssl wrote empty secrets and reported success; the
 * script then refused to overwrite that .env on a retry.
 *
 * The script cds to its parent directory, so each case runs a copy of it in a
 * temporary directory, never in the repository.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function sandbox(): string {
  const root = mkdtempSync(join(tmpdir(), 'archimap-env-'));
  dirs.push(root);
  mkdirSync(join(root, 'db'));
  for (const f of ['generate-selfhost-env.sh', 'mint-service-jwt.sh']) {
    copyFileSync(join(import.meta.dir, '..', 'db', f), join(root, 'db', f));
  }
  return root;
}

function run(root: string, path: string) {
  return Bun.spawnSync(['bash', join(root, 'db', 'generate-selfhost-env.sh')], {
    env: { PATH: path, HOME: root },
    stdout: 'pipe',
    stderr: 'pipe',
  });
}

describe('generate-selfhost-env.sh', () => {
  // Fails only `openssl rand -hex 24` (the database passwords) and delegates
  // every other call: the first call, an assignment, already stopped `set -e`,
  // so the defect showed only when a later, inline call failed.
  test('a failing openssl call leaves no .env and exits non-zero', () => {
    const root = sandbox();
    const bin = join(root, 'bin');
    mkdirSync(bin);
    const real = Bun.which('openssl');
    if (!real) throw new Error('openssl not found on PATH');
    writeFileSync(
      join(bin, 'openssl'),
      `#!/bin/sh\n[ "$1 $2 $3" = "rand -hex 24" ] && exit 1\nexec ${real} "$@"\n`,
    );
    chmodSync(join(bin, 'openssl'), 0o755);

    const r = run(root, `${bin}:${process.env.PATH}`);
    expect(r.exitCode).not.toBe(0);
    expect(existsSync(join(root, '.env'))).toBe(false);
  });

  test('with a working openssl it writes every secret, mode 0600', () => {
    const root = sandbox();
    const r = run(root, process.env.PATH ?? '');
    expect(r.exitCode).toBe(0);
    const env = Bun.file(join(root, '.env'));
    return env.text().then((text) => {
      const lines = text.trim().split('\n');
      expect(lines).toHaveLength(6);
      for (const line of lines) expect(line).toMatch(/^ARCHIMAP_[A-Z_]+=\S+$/);
      expect(statSync(join(root, '.env')).mode & 0o777).toBe(0o600);
    });
  });
});
