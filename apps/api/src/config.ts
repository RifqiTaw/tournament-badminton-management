import { z } from 'zod';

const portSchema = z.coerce.number().int().min(1).max(65535);

const environmentSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    HOST: z.string().default('0.0.0.0'),
    PORT: portSchema.optional(),
    API_PORT: portSchema.default(3000),
    DATABASE_URL: z.string().url(),
    JWT_SECRET: z.string().min(32),
    ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).default(900),
    REFRESH_TOKEN_TTL_SECONDS: z.coerce.number().int().min(300).default(2_592_000),
    COMMUNITY_INVITATION_TTL_SECONDS: z.coerce.number().int().min(3600).default(604_800),
    CORS_ORIGIN: z.string().default('http://localhost:3001'),
    SOCKET_PATH: z.string().startsWith('/').default('/socket.io'),
    COOKIE_SECURE: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    MIGRATE_ON_START: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
  })
  // The refresh token is an httpOnly cookie; without `Secure` it would be transmitted
  // over plain HTTP too. `COOKIE_SECURE` defaults to `false` so local HTTP development
  // works out of the box, but that default must never silently apply in production.
  .refine((env) => env.NODE_ENV !== 'production' || env.COOKIE_SECURE, {
    message: 'COOKIE_SECURE must be "true" when NODE_ENV=production (the refresh cookie must not be sent over plain HTTP)',
    path: ['COOKIE_SECURE'],
  })
  .transform(({ PORT, API_PORT, ...env }) => ({ ...env, PORT: PORT ?? API_PORT }));

export type ApiConfig = z.infer<typeof environmentSchema>;

export function loadConfig(environment: NodeJS.ProcessEnv = process.env): ApiConfig {
  return environmentSchema.parse(environment);
}
