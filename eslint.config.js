import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';

export default tseslint.config(
  // verification/ holds the Chrome DevTools orchestration scripts: Node scripts run by hand,
  // not part of the application bundle, so the browser-oriented rules do not apply to them.
  { ignores: ['dist', 'coverage', 'public', 'scripts', '.tools', 'verification'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.ts'],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ['tests/**/*.ts', '*.config.ts'],
    languageOptions: { globals: globals.node },
  },
);
