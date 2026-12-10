import { z } from 'zod';

import { entityIdSchema } from '../common/primitives.js';

/**
 * The logos a tournament shows on its court monitors while a court waits for its next
 * match. PNG and JPEG only: old TV browsers draw nothing else, and an SVG can carry script.
 */
export const MAX_TOURNAMENT_LOGOS = 4;
/** In characters of data URL; the browser shrinks a picture to this before sending it. */
export const MAX_TOURNAMENT_LOGO_LENGTH = 400_000;

export const tournamentLogoDataUrlSchema = z
  .string()
  .max(MAX_TOURNAMENT_LOGO_LENGTH, 'Gambar terlalu besar')
  .regex(/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/, 'Logo harus berupa gambar PNG atau JPG');

/** A logo never changes once uploaded, so whoever has read it by id may keep it. */
export const tournamentLogoSchema = z.object({
  id: entityIdSchema,
  name: z.string(),
  dataUrl: tournamentLogoDataUrlSchema,
});
export type TournamentLogo = z.infer<typeof tournamentLogoSchema>;

/** What a monitor asks often: which logos, in which order, without the pictures. */
export const tournamentLogoRefSchema = z.object({ id: entityIdSchema });
export type TournamentLogoRef = z.infer<typeof tournamentLogoRefSchema>;

export const uploadTournamentLogoRequestSchema = z.object({
  name: z.string().trim().min(1).max(120),
  dataUrl: tournamentLogoDataUrlSchema,
});
export type UploadTournamentLogoRequest = z.infer<typeof uploadTournamentLogoRequestSchema>;

/** Every logo of the tournament, in the order to show them. */
export const orderTournamentLogosRequestSchema = z.object({
  ids: z.array(entityIdSchema).max(MAX_TOURNAMENT_LOGOS),
});
export type OrderTournamentLogosRequest = z.infer<typeof orderTournamentLogosRequestSchema>;
