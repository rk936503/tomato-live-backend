import { loadEnv } from '../../src/config/env';

const valid = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
  JWT_SECRET: 'x'.repeat(32),
  WEBHOOK_SECRET: 'whsec_example',
};

describe('loadEnv', () => {
  it('applies safe defaults', () => {
    const env = loadEnv(valid);
    expect(env).toMatchObject({ NODE_ENV: 'development', PORT: 3000, EVAL_MODE: false });
  });

  it('parses numbers and booleans, including the string "false"', () => {
    expect(loadEnv({ ...valid, PORT: '8080', EVAL_MODE: 'true' })).toMatchObject({
      PORT: 8080,
      EVAL_MODE: true,
    });
    expect(loadEnv({ ...valid, EVAL_MODE: 'false' }).EVAL_MODE).toBe(false);
  });

  it('treats an empty optional value as not set', () => {
    expect(loadEnv({ ...valid, LLM_API_KEY: '' }).LLM_API_KEY).toBeUndefined();
  });

  it.each([
    ['DATABASE_URL', 'mysql://localhost/db'],
    ['DATABASE_URL', undefined],
    ['REDIS_URL', 'localhost:6379'],
    ['JWT_SECRET', 'too-short'],
    ['JWT_SECRET', ''],
    ['WEBHOOK_SECRET', undefined],
    ['EVAL_MODE', 'yes'],
    ['PORT', 'abc'],
    ['PORT', '70000'],
    ['NODE_ENV', 'staging'],
  ])('rejects %s=%s', (key, value) => {
    expect(() => loadEnv({ ...valid, [key]: value })).toThrow(key);
  });

  it('never prints a secret value in the error', () => {
    expect.assertions(1);
    try {
      loadEnv({ ...valid, JWT_SECRET: 'leaky-secret' });
    } catch (error) {
      expect((error as Error).message).not.toContain('leaky-secret');
    }
  });
});
