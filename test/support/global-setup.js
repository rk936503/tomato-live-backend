// Runs once before the integration tests. It stops the run with one clear
// message instead of letting every test fail or time out.
const { readdirSync, statSync } = require('node:fs');
const { join } = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { Client } = require('pg');
const Redis = require('ioredis').default;
const { readTestEnv } = require('./test-env');

const WAIT_MS = 15_000;
const HINT = 'Start the test services with: npm run test:setup';
const MIGRATIONS = join(__dirname, '../../prisma/migrations');

// Waiting cannot fix these: wrong password, access refused, no such database,
// or a server that wants a password when the test server needs none.
const isLoginRefused = (error) =>
  ['28P01', '28000', '3D000'].includes(error.code) || /SASL|NOAUTH/.test(error.message);

async function waitFor(name, url, check) {
  const { host } = new URL(url); // host and port only, never the credentials
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      const reason = error.code ?? error.message;
      if (isLoginRefused(error)) {
        throw new Error(
          `${name} at ${host} refused the login. ` +
            `Another server is probably using this port. ${HINT}`,
        );
      }
      if (Date.now() > deadline) {
        throw new Error(`${name} is not reachable at ${host} (${reason}). ${HINT}`);
      }
      await sleep(500);
    }
  }
}

async function checkPostgres(connectionString) {
  const client = new Client({ connectionString, connectionTimeoutMillis: 2000 });
  client.on('error', () => {}); // reported by the failing query instead
  try {
    await client.connect();
    const { rows } = await client.query("SELECT to_regclass('public._prisma_migrations') AS found");
    if (!rows[0].found) return [];
    const applied = await client.query(
      'SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL',
    );
    return applied.rows.map((row) => row.migration_name);
  } finally {
    await client.end().catch(() => {});
  }
}

async function checkRedis(url) {
  // retryStrategy: null means one attempt, so this never retries forever.
  const redis = new Redis(url, { lazyConnect: true, retryStrategy: null, connectTimeout: 2000 });
  let failure;
  redis.on('error', (error) => (failure = error));
  try {
    await redis.connect();
    await redis.ping();
  } catch (error) {
    throw failure ?? error;
  } finally {
    redis.disconnect();
  }
}

module.exports = async function globalSetup() {
  const env = readTestEnv();
  const [applied] = await Promise.all([
    waitFor('PostgreSQL', env.DATABASE_URL, () => checkPostgres(env.DATABASE_URL)),
    waitFor('Redis', env.REDIS_URL, () => checkRedis(env.REDIS_URL)),
  ]);

  const missing = readdirSync(MIGRATIONS)
    .filter((name) => statSync(join(MIGRATIONS, name)).isDirectory())
    .filter((name) => !applied.includes(name));
  if (missing.length > 0) {
    throw new Error(`The test database is missing migrations: ${missing.join(', ')}. ${HINT}`);
  }
};
