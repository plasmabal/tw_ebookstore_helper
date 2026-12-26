// 測試分四組（說明見 docs/Extension_Testing_Patterns.md § 7）：
//   logic     — 純函數，不開瀏覽器
//   headless  — headless shell + 模擬的 chrome API，不會搶 focus
//   extension — 真 Chrome + 真擴充功能，離線，會搶 focus
//   e2e       — 真 Chrome + 真實網站，需網路，會搶 focus
module.exports = {
  testTimeout: 30000,
  verbose: true,
  projects: [
    {
      displayName: 'logic',
      testEnvironment: 'node',
      testMatch: ['<rootDir>/tests/logic.test.js', '<rootDir>/tests/logic/*.test.js']
    },
    {
      displayName: 'headless',
      testEnvironment: 'node',
      testMatch: ['<rootDir>/tests/headless/*.test.js']
    },
    {
      displayName: 'extension',
      testEnvironment: 'node',
      testMatch: ['<rootDir>/tests/extension/*.test.js'],
      setupFilesAfterEnv: ['<rootDir>/tests/setup.js']
    },
    {
      displayName: 'e2e',
      testEnvironment: 'node',
      testMatch: ['<rootDir>/tests/*.test.js'],
      testPathIgnorePatterns: ['/node_modules/', '<rootDir>/tests/logic\\.test\\.js$'],
      setupFilesAfterEnv: ['<rootDir>/tests/setup.js']
    }
  ]
};
