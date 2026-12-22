import { readFileSync } from 'node:fs';
import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const { forbiddenPatterns } = JSON.parse(
  readFileSync(new URL('./.critic.json', import.meta.url), 'utf8'),
);

function patternRule({ regex, flags, message }) {
  const forbidden = new RegExp(regex, flags);
  return {
    create(context) {
      return {
        Program(node) {
          if (forbidden.test(context.sourceCode.text)) context.report({ node, message });
        },
      };
    },
  };
}

// One shared plugin object: flat config rejects redefining a plugin with a different object.
const critic = {
  rules: Object.fromEntries(forbiddenPatterns.map((pattern) => [pattern.name, patternRule(pattern)])),
};

// Each package (and its test folder) has a tsconfig, so the project service needs no default project.
const typedSources = {
  files: [
    'packages/core/**/*.ts',
    'packages/mcp/**/*.ts',
    'apps/api/**/*.ts',
    'apps/web/**/*.ts',
    'apps/web/**/*.tsx',
    'apps/extension/src/**/*.ts',
    'apps/extension/src/**/*.tsx',
    'apps/extension/test/**/*.ts',
    'apps/extension/test/**/*.tsx',
  ],
  languageOptions: {
    parserOptions: { tsconfigRootDir: import.meta.dirname, projectService: true },
  },
  rules: { '@typescript-eslint/no-floating-promises': 'error' },
};

// Browser code: DOM globals plus the Rules of Hooks.
const webSources = {
  files: ['apps/web/**/*.ts', 'apps/web/**/*.tsx', 'apps/extension/src/**/*.ts', 'apps/extension/src/**/*.tsx'],
  languageOptions: { globals: globals.browser },
  plugins: { 'react-hooks': reactHooks },
  rules: reactHooks.configs.recommended.rules,
};

// Services must stay storage-agnostic: no direct pg or db adapter imports.
const serviceDbBoundary = {
  files: ['apps/api/src/services/**/*.{ts,js}'],
  rules: {
    'no-restricted-imports': ['error', {
      paths: [{ name: 'pg', message: 'Services must use store interfaces, never pg directly.' }],
      patterns: [{ group: ['**/db/*', '../db/*'], message: 'Services must not import database adapters.' }],
    }],
  },
};

export default tseslint.config(
  { ignores: ['**/dist/**', '**/*.tsbuildinfo', 'apps/android/**'] },
  js.configs.recommended,
  tseslint.configs.recommended,
  { languageOptions: { globals: globals.node } },
  typedSources,
  webSources,
  serviceDbBoundary,
  ...forbiddenPatterns.map((pattern) => ({
    files: pattern.include,
    ignores: pattern.exclude,
    plugins: { critic },
    rules: { [`critic/${pattern.name}`]: 'error' },
  })),
);
