import js from '@eslint/js'
import hooks from 'eslint-plugin-react-hooks'
import ts from 'typescript-eslint'

export default ts.config(
  { ignores: ['out', 'out-e2e', 'dist', 'node_modules', 'test-results', 'playwright-report'] },
  js.configs.recommended,
  ...ts.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': 'error',
      'no-restricted-syntax': ['error',
        { selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']", message: 'El contenido del repositorio siempre es texto.' },
        { selector: "Property[key.name='shell'][value.value=true]", message: 'Git se ejecuta sin shell.' }]
    }
  },
  { files: ['src/renderer/**/*.{ts,tsx}'], plugins: { 'react-hooks': hooks }, rules: { ...hooks.configs.recommended.rules } },
  { files: ['src/renderer/**/*.{ts,tsx}'], rules: { 'no-restricted-imports': ['error', { patterns: ['electron', 'node:*', '**/main/**'] }] } },
  { files: ['src/main/git/**/*.ts'], rules: { 'no-restricted-imports': ['error', { paths: ['electron'], patterns: ['react', '**/renderer/**'] }] } },
  { files: ['scripts/**/*.mjs', 'tests/**/*.mjs', '*.mjs'], languageOptions: { globals: { process: 'readonly', console: 'readonly', Buffer: 'readonly', URL: 'readonly', setTimeout: 'readonly', performance: 'readonly', AbortSignal: 'readonly', fetch: 'readonly', window: 'readonly' } } }
)
