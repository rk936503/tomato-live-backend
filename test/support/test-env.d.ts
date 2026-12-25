type TestTargets = { DATABASE_URL: string; REDIS_URL: string };
export function applyTestEnv(): void;
export function assertSafeTestTargets(env: TestTargets): void;
export function readTestEnv(): TestTargets & Record<string, string>;
