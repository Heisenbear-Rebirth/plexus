import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Tests must not write outside the project, so this replaces os.tmpdir().
// The products under test report drive letters in upper case; a shell may have started this with a lower-case one.
const project = resolve(fileURLToPath(new URL('../..', import.meta.url))).replace(/^[a-z]:/, drive => drive.toUpperCase());
const directory = join(project, '.plexus', 'test-tmp');
const STALE_MS = 60 * 60 * 1000;

mkdirSync(directory, { recursive: true });
// A test that could not remove its folder (a file still open on Windows) leaves it for a later run.
for (const name of readdirSync(directory)) {
  const path = join(directory, name);
  try { if (Date.now() - statSync(path).mtimeMs > STALE_MS) rmSync(path, { recursive: true, force: true }); } catch { /* another run removed it */ }
}

export const tmpdir = () => directory;
