const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: 'test/e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  workers: process.env.CI ? 1 : 4,
  reporter: process.env.CI ? 'github' : 'list',
  // A trace is recorded for every test and only then thrown away. Locally, ask for one with --trace=retain-on-failure.
  use: { trace: process.env.CI ? 'retain-on-failure' : 'off' },
});
