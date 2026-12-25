const base = {
  testEnvironment: 'node',
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.json' }] },
  setupFiles: ['<rootDir>/test/support/setup-env.js'],
};

/** @type {import('jest').Config} */
module.exports = {
  // One file at a time: integration tests share, and empty, one database.
  maxWorkers: 1,
  // Race tests do hundreds of real transactions, which take over 5 seconds (the
  // default) on a slower computer. Missing services do not wait for this limit:
  // global-setup.js reports them first.
  testTimeout: 30_000,
  projects: [
    { ...base, displayName: 'unit', testMatch: ['<rootDir>/test/unit/**/*.spec.ts'] },
    {
      ...base,
      displayName: 'integration',
      testMatch: ['<rootDir>/test/integration/**/*.spec.ts'],
      globalSetup: '<rootDir>/test/support/global-setup.js',
    },
  ],
};
