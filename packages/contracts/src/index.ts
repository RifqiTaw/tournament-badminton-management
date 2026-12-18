/**
 * @tournament/contracts — Zod API contracts shared by the API and the frontend.
 *
 * The wire contract, and nothing else. No database types, no framework types, no
 * tournament rules: the engine remains the source of truth for domain invariants,
 * and these schemas validate shape, range and payload coherence only.
 *
 * The single runtime dependency is Zod. The engine is a type-only dependency, used
 * for compile-time drift guards that fail the build if a contract falls behind.
 */

import './common/locale.js';

export * from './common/type-assert.js';
export * from './common/primitives.js';
export * from './common/envelope.js';
export * from './enums.js';
export * from './errors/codes.js';
export * from './errors/catalogue.js';
export * from './resources/configuration.js';
export * from './resources/community.js';
export * from './resources/auth.js';
export * from './resources/tournament.js';
export * from './resources/category.js';
export * from './resources/rubber.js';
export * from './resources/player.js';
export * from './resources/team.js';
export * from './resources/registration.js';
export * from './resources/stage.js';
export * from './resources/match.js';
export * from './resources/standings.js';
export * from './resources/qualification.js';
export * from './resources/bracket.js';
export * from './resources/integration.js';
export * from './resources/schedule-import.js';
export * from './resources/participant-import.js';
export * from './realtime.js';
export * from './resources/relay.js';
export * from './resources/public-live.js';
export * from './resources/shuttle.js';
export * from './resources/tournament-logo.js';
export * from './resources/scoresheet.js';
export * from './resources/server-status.js';
