const { execSync } = require('node:child_process');
const path = require('node:path');

module.exports = async () => {
  require('./env.js');
  if (!/test/.test(process.env.DATABASE_URL)) throw new Error('Refusing to run e2e tests against a database whose name does not contain "test"');
  execSync('npx prisma migrate deploy', { cwd: path.join(__dirname, '..'), env: process.env, stdio: 'pipe' });
};
