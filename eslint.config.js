import js from '@eslint/js';
import tseslint from 'typescript-eslint';

/**
 * Architectural boundary enforcement for packages/domain.
 *
 * The domain engine must stay pure: no infrastructure imports, no ambient
 * non-determinism. These rules are the automated half of ADR-001; the other
 * half is the empty `dependencies` map in packages/domain/package.json.
 */
const FORBIDDEN_DOMAIN_IMPORTS = [
  // Node built-ins (the engine must not touch fs, net, crypto, env, ...)
  'fs', 'node:fs', 'fs/promises', 'node:fs/promises',
  'path', 'node:path',
  'crypto', 'node:crypto',
  'os', 'node:os',
  'http', 'node:http', 'https', 'node:https',
  'net', 'node:net',
  'child_process', 'node:child_process',
  'process', 'node:process',
  'url', 'node:url',
  'worker_threads', 'node:worker_threads',
  // Infrastructure / frameworks
  'pg', 'postgres', 'drizzle-orm', 'drizzle-kit',
  'express', 'socket.io', 'socket.io-client',
  'next', 'react', 'react-dom',
  'zod',
];

export default tseslint.config(
  {
    ignores: ['**/dist/**', '**/node_modules/**', '**/coverage/**'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['packages/domain/src/**/*.ts'],
    languageOptions: {
      globals: {},
    },
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: FORBIDDEN_DOMAIN_IMPORTS.map((name) => ({
            name,
            message:
              'packages/domain must have zero runtime dependencies and no infrastructure imports (ADR-001).',
          })),
          patterns: [
            {
              group: ['**/apps/**', '**/database/**', '**/contracts/**'],
              message: 'The domain engine may not depend on other packages (ADR-001).',
            },
          ],
        },
      ],
      // Ambient non-determinism is banned: time and randomness are injected.
      'no-restricted-globals': [
        'error',
        { name: 'Date', message: 'Use the injected Clock instead of ambient time (ADR-001).' },
        { name: 'process', message: 'The domain engine may not read the environment (ADR-001).' },
        { name: 'console', message: 'The domain engine may not perform I/O (ADR-001).' },
      ],
      'no-restricted-properties': [
        'error',
        {
          object: 'Math',
          property: 'random',
          message: 'Use the injected SeededRng instead of Math.random() (ADR-009).',
        },
        {
          object: 'Date',
          property: 'now',
          message: 'Use the injected Clock instead of Date.now() (ADR-001).',
        },
        {
          object: 'crypto',
          property: 'randomUUID',
          message: 'Identifiers are injected by the application layer (ADR-020).',
        },
      ],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      'no-console': 'error',
    },
  },
  {
    files: ['packages/domain/tests/**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },
  {
    /**
     * packages/scheduler is a generic, reusable library: the same purity rules as the
     * domain engine, and no knowledge of any other workspace package — not even the
     * tournament domain. Applications adapt their entities to it, never the reverse.
     */
    files: ['packages/scheduler/src/**/*.ts'],
    languageOptions: {
      globals: {},
    },
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: FORBIDDEN_DOMAIN_IMPORTS.map((name) => ({
            name,
            message: 'packages/scheduler must have zero runtime dependencies and no infrastructure imports.',
          })),
          patterns: [
            {
              group: ['@tournament/*', '**/apps/**', '**/packages/**'],
              message: 'The scheduler core is generic: it may not depend on any application or workspace package.',
            },
          ],
        },
      ],
      'no-restricted-globals': [
        'error',
        { name: 'Date', message: 'Instants are parsed explicitly (parseInstant) so the host timezone cannot leak in.' },
        { name: 'process', message: 'The scheduler may not read the environment.' },
        { name: 'console', message: 'The scheduler may not perform I/O.' },
      ],
      'no-restricted-properties': [
        'error',
        { object: 'Math', property: 'random', message: 'The scheduler must be deterministic.' },
      ],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      'no-console': 'error',
    },
  },
  {
    files: ['packages/scheduler/tests/**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },
  {
    /**
     * packages/contracts is the wire contract. Zod is its only runtime dependency;
     * the engine is type-only, and no database or framework package may appear at all.
     */
    files: ['packages/contracts/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            ...FORBIDDEN_DOMAIN_IMPORTS.filter((name) => name !== 'zod').map((name) => ({
              name,
              message:
                'packages/contracts may not depend on databases, frameworks or Node built-ins. Zod is the only runtime dependency.',
            })),
            {
              name: '@tournament/domain',
              importNames: ['default'],
              message:
                'Import only TYPES from the engine (`import type`). A runtime import would couple the wire contract to the engine.',
            },
          ],
          patterns: [
            {
              group: ['**/apps/**', '**/database/**'],
              message: 'packages/contracts may not depend on applications or persistence.',
            },
          ],
        },
      ],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      'no-console': 'error',
    },
  },
  {
    files: ['packages/contracts/tests/**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-non-null-assertion': 'off',
      // Tests drop fields by destructuring to prove a schema requires them.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { varsIgnorePattern: '^_', argsIgnorePattern: '^_', ignoreRestSiblings: true },
      ],
    },
  },
  {
    files: ['apps/web/src/**/*.{ts,tsx}', 'apps/web/tests/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@tournament/database',
              message: 'The frontend must access persistence only through the HTTP API.',
            },
            {
              name: '@tournament/domain',
              message: 'The frontend renders API projections and must not recompute domain rules.',
            },
            {
              name: '@tournament/api',
              message: 'The frontend may depend on API contracts, never the API implementation.',
            },
          ],
          patterns: [
            {
              group: ['**/packages/database/**', '**/packages/domain/**', '**/apps/api/**'],
              message: 'apps/web may depend only on contracts and the HTTP API boundary.',
            },
          ],
        },
      ],
    },
  },
);
