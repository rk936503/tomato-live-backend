import { assertSafeTestTargets, readTestEnv } from '../support/test-env';

const safe = {
  DATABASE_URL: 'postgresql://tomato@127.0.0.1:55432/tomato_test',
  REDIS_URL: 'redis://127.0.0.1:56379',
};

describe('test environment safety', () => {
  it('accepts the committed .env.test, and this process uses it', () => {
    const env = readTestEnv();
    expect(process.env.DATABASE_URL).toBe(env.DATABASE_URL);
    expect(process.env.REDIS_URL).toBe(env.REDIS_URL);
    expect(process.env.LLM_API_KEY).toBeUndefined();
  });

  it.each([
    ['a Railway public database', { DATABASE_URL: 'postgresql://u:hunter2@x.proxy.rlwy.net:1234/railway' }],
    ['a remote database named like a test one', { DATABASE_URL: 'postgresql://u:hunter2@db.example.com/tomato_test' }],
    ['a remote host hidden in a parameter', { DATABASE_URL: `${safe.DATABASE_URL}?host=db.example.com` }],
    ['the local development database', { DATABASE_URL: 'postgresql://u:hunter2@127.0.0.1:5432/tomato' }],
    ['a name that only contains "test"', { DATABASE_URL: 'postgresql://u:hunter2@127.0.0.1/latest' }],
    ['a remote Redis', { REDIS_URL: 'redis://default:hunter2@redis.railway.internal:6379' }],
  ])('refuses %s, without printing the password', (_, change) => {
    const check = () => assertSafeTestTargets({ ...safe, ...change });
    expect(check).toThrow('Refusing to run tests');
    expect(check).not.toThrow('hunter2');
  });
});
