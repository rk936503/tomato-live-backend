import 'reflect-metadata';

// Tests always use their own database and Redis database number, never the
// ones in .env, so running them cannot damage development data.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://tomato:tomato@localhost:5432/tomato_test';
process.env.REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/1';
process.env.JWT_SECRET = 'test-only-jwt-secret-at-least-32-characters';
process.env.WEBHOOK_SECRET = 'whsec_test_only';
process.env.EVAL_MODE = 'true';
delete process.env.LLM_API_KEY;
