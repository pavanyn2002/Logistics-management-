import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The running release (PRD INS-2): the API package's version, and the commit it was built from when the build passed
 * one (`GIT_COMMIT`, set by `deploy/upgrade.sh`). Reported by `/health`, so an upgrade can wait for the new version.
 */
function readVersion(): string {
  try {
    // dist/common or src/common, two levels below the package.
    const pkg = JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8')) as { version?: unknown };
    return typeof pkg.version === 'string' ? pkg.version : 'unknown';
  } catch {
    return 'unknown';
  }
}

export const APP_VERSION = readVersion();
export const APP_COMMIT = /^[0-9a-f]{7,40}$/.test(process.env.GIT_COMMIT ?? '') ? (process.env.GIT_COMMIT as string) : 'unknown';
