/**
 * Jest Configuration - Backend
 *
 * Configuración para testing de API con Supertest y validación Zod
 * Tests sobre sistema REAL (sin mocks de BD)
 */

module.exports = {
  testEnvironment: 'node',
  testMatch: [
    '**/__tests__/**/*.test.js',
    '**/__tests__/**/*.spec.js'
  ],
  testPathIgnorePatterns: [
    '/node_modules/',
    '/prisma/',
    '/uploads/'
  ],
  coverageDirectory: '__tests__/reports/coverage',
  collectCoverageFrom: [
    'controllers/**/*.js',
    'models/**/*.js',
    'routes/**/*.js',
    'middleware/**/*.js',
    'services/**/*.js',
    '!**/node_modules/**'
  ],
  setupFilesAfterEnv: ['<rootDir>/__tests__/setup/jest.setup.js'],
  globalSetup: '<rootDir>/__tests__/setup/globalSetup.js',
  globalTeardown: '<rootDir>/__tests__/setup/globalTeardown.js',
  testTimeout: 30000,
  verbose: true,
  forceExit: true,
  detectOpenHandles: true,
  reporters: [
    'default',
    ['jest-html-reporters', {
      publicPath: '__tests__/reports',
      filename: 'test-report.html',
      pageTitle: 'Backend API Test Report - Alo Ganagas',
      expand: true,
      openReport: false,
      includeFailureMsg: true,
      enableMergeData: true
    }]
  ],
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/$1'
  }
};
