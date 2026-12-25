// Lint with `npx eslint .`; CI runs the same command.
import js from '@eslint/js';
import globals from 'globals';

export default [
  {ignores: ['node_modules/', '.context/', '.venv/', 'examples/']},
  js.configs.recommended,
  // Leaving out fields with a rest pattern, such as `const {id, ...rest} = message`, is deliberate.
  {rules: {'no-unused-vars': ['error', {ignoreRestSiblings: true}]}},
  // Page modules run in the browser.
  {files: ['**/*.mjs'], languageOptions: {sourceType: 'module', globals: globals.browser}},
  // events.js, nav.js and theme.js are classic scripts that each page loads before its module.
  {files: ['**/*.js'], languageOptions: {sourceType: 'script', globals: globals.browser}},
  // loupe.py pastes linked-run.mjs after oversight.mjs into one script, so it uses that file's helpers.
  {files: ['web/linked-run.mjs'], languageOptions: {globals: {$: 'readonly', element: 'readonly', disclosure: 'readonly', teamColors: 'readonly'}}},
  // Tests, the Playwright config, and the export renderer run in Node.
  {files: ['tests/**', 'playwright.config.mjs', 'web/render_export.mjs'], languageOptions: {globals: {...globals.node, ...globals.browser}}},
  {files: ['**/*.cjs'], languageOptions: {sourceType: 'commonjs', globals: {...globals.node, ...globals.browser}}},
];
