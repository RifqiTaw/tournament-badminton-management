// Builds self-contained upload packages for hosts whose `npm install` can't see the monorepo
// (cPanel's Node.js Selector installs from a separate nodevenv folder holding only package.json,
// so npm workspaces and local file: dependencies never resolve there). Each package gets a plain
// package.json listing only third-party runtime deps, pinned to the versions installed here; the
// @tournament/* workspaces are bundled (api) or already compiled into .next (web).
//
// Both packages keep the monorepo's apps/<name>/ nesting on purpose: the code locates the shared
// .env (and Turbopack its runtime root) by relative paths that assume that depth.
import { execFileSync, execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// `npm run deploy:build` packages for the cPanel host with .env.production into deploy/.
// `npm run deploy:build -- --env .env.vps --out deploy-vps` packages the same code for a VPS
// with its own environment file (NEXT_PUBLIC_* values differ, and they are fixed at build time).
const option = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : (process.argv[index + 1] ?? fail(`${name} needs a value.`));
};
const envName = option('--env', '.env.production');
const out = path.join(root, option('--out', 'deploy'));
const envFile = path.join(root, envName);

if (!existsSync(envFile)) fail(`Missing ${envName} at the repo root (copy .env.example and fill in production values).`);
const envText = readFileSync(envFile, 'utf8');
if (envText.includes('GANTI_')) fail(`${envName} still contains a GANTI_ placeholder — fill in the real value first.`);

// NEXT_PUBLIC_* are inlined into the client bundle at build time, so build with production values.
execSync('npm run build', { cwd: root, stdio: 'inherit', env: { ...process.env, ...parseEnv(envText) } });

rmSync(out, { recursive: true, force: true });

const apiDir = path.join(out, 'tournament-api');
const apiDependencies = runtimeDependencies('apps/api', 'packages/database', 'packages/domain', 'packages/contracts');
await build({
  entryPoints: [path.join(root, 'apps/api/dist/server.js')],
  outfile: path.join(apiDir, 'apps/api/dist/server.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  external: Object.keys(apiDependencies).flatMap((name) => [name, `${name}/*`]),
  logLevel: 'warning',
});
// runMigrations() resolves ../migrations from the bundle's own location.
cpSync(path.join(root, 'packages/database/migrations'), path.join(apiDir, 'apps/api/migrations'), { recursive: true });
writePackageJson(apiDir, { name: 'tournament-api', type: 'module', dependencies: apiDependencies });
cpSync(envFile, path.join(apiDir, '.env'));

const webDir = path.join(out, 'tournament-web');
const webApp = path.join(webDir, 'apps/web');
cpSync(path.join(root, 'apps/web/.next'), path.join(webApp, '.next'), {
  recursive: true,
  filter: (source) => !/[\\/]\.next[\\/](cache|dev)([\\/]|$)/.test(source),
});
cpSync(path.join(root, 'apps/web/server.js'), path.join(webApp, 'server.js'));
// Static files served as-is (the scorer service worker, its manifest and icons).
if (existsSync(path.join(root, 'apps/web/public'))) cpSync(path.join(root, 'apps/web/public'), path.join(webApp, 'public'), { recursive: true });
// Ship the config as plain JS so the server never has to transpile TypeScript at startup.
await build({
  entryPoints: [path.join(root, 'apps/web/next.config.ts')],
  outfile: path.join(webApp, 'next.config.mjs'),
  platform: 'node',
  format: 'esm',
  logLevel: 'warning',
});
writePackageJson(webDir, { name: 'tournament-web', dependencies: runtimeDependencies('apps/web') });
cpSync(envFile, path.join(webDir, '.env'));

for (const name of ['tournament-api', 'tournament-web']) zip(name);
console.log(`\nDeploy packages ready in ${out}`);

function runtimeDependencies(...workspaces) {
  const names = new Set(
    workspaces
      .flatMap((workspace) => Object.keys(readJson(path.join(root, workspace, 'package.json')).dependencies ?? {}))
      .filter((name) => !name.startsWith('@tournament/')),
  );
  return Object.fromEntries(
    [...names].sort().map((name) => {
      const local = workspaces
        .map((workspace) => path.join(root, workspace, 'node_modules', name, 'package.json'))
        .find((candidate) => existsSync(candidate));
      return [name, readJson(local ?? path.join(root, 'node_modules', name, 'package.json')).version];
    }),
  );
}

function writePackageJson(directory, fields) {
  mkdirSync(directory, { recursive: true });
  const content = { ...fields, private: true, engines: { node: '>=20' } };
  writeFileSync(path.join(directory, 'package.json'), `${JSON.stringify(content, null, 2)}\n`);
}

function zip(name) {
  const archive = path.join(out, `${name}.zip`);
  // Windows 10+ ships bsdtar as tar.exe, which writes zip archives; Git Bash's GNU tar can't.
  // On Linux/macOS `tar -a` would silently write a plain tar named .zip, so use zip there.
  const files = ['.env', 'package.json', 'apps'];
  try {
    if (process.platform === 'win32') {
      const tar = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
      execFileSync(tar, ['-a', '-c', '-f', archive, '-C', path.join(out, name), ...files]);
    } else {
      execFileSync('zip', ['-q', '-r', archive, ...files], { cwd: path.join(out, name) });
    }
  } catch {
    console.warn(`Could not create ${archive} automatically — zip the contents of ${path.join(out, name)} yourself.`);
  }
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
