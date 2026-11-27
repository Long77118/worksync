import js from '@eslint/js';
import ts from 'typescript-eslint';
export default [
  { ignores: ['**/dist/**', '**/node_modules/**', '**/.wrangler/**', 'playwright-report/**', 'test-results/**'] },
  ...ts.configs.recommended,
  { files: ['**/*.ts', '**/*.tsx'], rules: { ...js.configs.recommended.rules, 'no-undef': 'off', 'no-unused-vars': 'off' } },
];
