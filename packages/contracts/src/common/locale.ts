import { z } from 'zod';

/**
 * Zod's built-in messages ("Too small: expected …") are shown to organisers, and every
 * organiser reads Indonesian. Imported first by the package entry so both the API and
 * the web app validate with Indonesian messages.
 */
z.config(z.locales.id());
