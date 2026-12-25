// npm run test:setup - starts the test services and applies all migrations.
// Written in Node, not shell, so it also works on Windows.
const { spawnSync } = require('node:child_process');
const { join } = require('node:path');
const { readTestEnv } = require('../test/support/test-env');

const root = join(__dirname, '..');

function run(step, command, args, env = process.env) {
  console.log(`\n${step}`);
  const { status, error } = spawnSync(command, args, { cwd: root, env, stdio: 'inherit' });
  if (error || status !== 0) {
    console.error(`\nFailed: ${step}${error ? ` (${error.code})` : ''}`);
    process.exit(1);
  }
}

run('Starting PostgreSQL and Redis for tests, and waiting until they are healthy', 'docker', [
  'compose', '-f', 'docker-compose.test.yml', 'up', '--detach', '--wait',
]);

// The test URL is passed explicitly. The Prisma CLI also reads .env, but never
// replaces a variable that is already set, so it cannot reach another database.
run(
  'Applying migrations to the test database',
  process.execPath,
  ['node_modules/prisma/build/index.js', 'migrate', 'deploy'],
  { ...process.env, ...readTestEnv() },
);

console.log('\nReady. Run: npm test');
