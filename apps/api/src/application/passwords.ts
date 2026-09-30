import { randomBytes } from 'node:crypto';

import { argon2id, argon2Verify } from 'hash-wasm';

// WebAssembly rather than the native `argon2` addon: its prebuilt binaries need glibc >= 2.34,
// which older shared hosts (e.g. DomaiNesia's CloudLinux) don't have. The parameters match the
// `argon2` package's defaults, so hashes made by either library verify with the other.
export function hashPassword(password: string): Promise<string> {
  return argon2id({
    password,
    salt: randomBytes(16),
    iterations: 3,
    memorySize: 65_536,
    parallelism: 4,
    hashLength: 32,
    outputType: 'encoded',
  });
}

export function verifyPassword(hash: string, password: string): Promise<boolean> {
  return argon2Verify({ password, hash });
}
