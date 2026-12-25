// Plain JavaScript because Jest and scripts/test-setup.js both load it directly.
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { parse } = require('dotenv');

const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '[::1]'];

/**
 * Tests delete all data. Throws unless both URLs are on this computer and the
 * database name ends in "_test". Messages never contain the URL: it may hold a
 * password.
 */
function assertSafeTestTargets(env) {
  const database = new URL(env.DATABASE_URL);
  const redis = new URL(env.REDIS_URL);
  if (!LOCAL_HOSTS.includes(database.hostname) || database.searchParams.has('host')) {
    throw new Error('Refusing to run tests: DATABASE_URL is not on this computer');
  }
  if (!database.pathname.endsWith('_test')) {
    throw new Error('Refusing to run tests: the database name does not end in "_test"');
  }
  if (!LOCAL_HOSTS.includes(redis.hostname)) {
    throw new Error('Refusing to run tests: REDIS_URL is not on this computer');
  }
}

/** Reads .env.test. Shell variables and .env are ignored on purpose. */
function readTestEnv() {
  const env = parse(readFileSync(join(__dirname, '../../.env.test')));
  assertSafeTestTargets(env);
  return env;
}

/** Replaces any value already set, for example a production URL in the shell. */
function applyTestEnv() {
  Object.assign(process.env, readTestEnv());
  // Tests must never call a paid API.
  delete process.env.LLM_API_KEY;
}

module.exports = { applyTestEnv, assertSafeTestTargets, readTestEnv };
