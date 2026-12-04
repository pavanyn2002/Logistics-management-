/**
 * Applies an install profile to a running API (PRD INS-1, task L19). Inside the API container (deploy/configure.sh
 * runs this for you):
 *
 *   docker compose exec -T -e LMS_ADMIN_EMAIL -e LMS_ADMIN_PASSWORD api node dist/install/cli.js - < install.json
 *   ... node dist/install/cli.js --dry-run - < install.json     (says what it would change, changes nothing)
 *
 * Signs in with LMS_ADMIN_EMAIL and LMS_ADMIN_PASSWORD (or an access token in LMS_TOKEN); talks to LMS_API_URL
 * (default http://127.0.0.1:3000/api/v1). Exit codes: 0 applied, 1 refused by the API, 2 a bad file or setup.
 */
import { readFileSync } from 'node:fs';
import { runInstall } from './run';

void runInstall(process.argv.slice(2), {
  env: process.env,
  readFile: (file) => readFileSync(file === '-' ? 0 : file, 'utf8'),
  fetch: (input, init) => fetch(input, init),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
}).then((code) => process.exit(code));
