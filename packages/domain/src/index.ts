/**
 * @tournament/domain — the pure badminton tournament engine.
 *
 * Zero runtime dependencies. No database, no HTTP, no DOM, no ambient clock, no
 * Math.random(). Every exported function is deterministic: the same inputs always
 * produce the same output.
 *
 * See README.md for the architectural contract and worked examples.
 */

export * from './support/index.js';
export * from './errors/index.js';
export * from './types/index.js';
export * from './config/index.js';
export * from './scoring/index.js';
export * from './round-robin/index.js';
export * from './draw/index.js';
export * from './standings/index.js';
export * from './qualification/index.js';
export * from './knockout/index.js';
export * from './state-machines/index.js';
export * from './withdrawal/index.js';
export * from './team-tie/index.js';
export * from './relay/index.js';
