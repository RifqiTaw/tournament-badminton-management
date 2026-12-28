import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';

describe('a bundle of this package', () => {
  // The deploy build bundles the API. A bundler drops a bare `import` of a file that
  // package.json does not declare as having side effects, which turns every built-in
  // validation message back into English.
  it('still validates with Indonesian messages', async () => {
    const bundle = await build({
      stdin: {
        contents: `
          import { nonEmptyTextSchema } from './src/index.ts';
          process.stdout.write(nonEmptyTextSchema.safeParse(1).error.issues[0].message);
        `,
        resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      },
      bundle: true,
      write: false,
      platform: 'node',
      format: 'esm',
      logLevel: 'silent',
    });
    // A fresh process: Zod keeps its language on globalThis, which this one may have set already.
    const message = execFileSync(process.execPath, ['--input-type=module'], {
      input: bundle.outputFiles[0]!.text,
      encoding: 'utf8',
    });

    expect(message).toMatch(/^Input tidak valid/);
  });
});
