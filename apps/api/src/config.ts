import { publicLiveModeSchema } from '@tournament/contracts';
import { z } from 'zod';

const portSchema = z.coerce.number().int().min(1).max(65535);

/** `KEY=` in an env file means "not set", not an empty value. */
/**
 * `TRUST_PROXY`: how `request.ip` is derived. Unset or `false` (the default) uses the TCP
 * peer and ignores every forwarded header, which is the only safe answer when clients can
 * reach the API directly. Otherwise it is a hop count (the number of trusted proxies
 * between the client and this process) or a comma-separated list of proxy addresses/CIDRs;
 * Express then reads the client from `X-Forwarded-For` counting from the right, so entries a
 * caller prepends are ignored. `true` is refused: it would trust any caller's header.
 */
const trustProxy = z.string().default('').transform((value, context): false | number | string[] => {
  const text = value.trim().toLowerCase();
  if (text === '' || text === 'false' || text === '0') return false;
  if (/^\d+$/.test(text)) {
    const hops = Number(text);
    if (hops <= 10) return hops;
  } else if (text !== 'true') {
    const entries = value.split(',').map((entry) => entry.trim()).filter((entry) => entry !== '');
    if (entries.length > 0 && entries.every((entry) => /^[0-9a-fA-F:./]+$|^(loopback|linklocal|uniquelocal)$/.test(entry))) return entries;
  }
  context.addIssue({ code: 'custom', message: 'TRUST_PROXY must be a hop count (1-10) or a comma-separated list of proxy addresses/CIDRs; "true" is refused because it trusts any caller' });
  return z.NEVER;
});

const emptyAsUnset = <T extends z.ZodType>(schema: T) => z.preprocess((value) => (value === '' ? undefined : value), schema);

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
    TRUST_PROXY: trustProxy,
    /** Requests per minute one address may make to the public (signed-out) endpoints. */
    PUBLIC_RATE_LIMIT_PER_MINUTE: emptyAsUnset(z.coerce.number().int().min(10).max(100_000).default(120)),
    /**
     * The server owner's emergency switch for every tournament's public live scores
     * (NORMAL, SLOW or PAUSED; applied after a restart). Each tournament's admins have
     * their own switch too; viewers get the stricter of the two.
     */
    PUBLIC_LIVE_MODE: emptyAsUnset(z.preprocess((value) => (typeof value === 'string' ? value.trim().toUpperCase() : value), publicLiveModeSchema).default('NORMAL')),
    /** "true" lets anyone create an account; otherwise only someone holding an invitation can. */
    OPEN_REGISTRATION: emptyAsUnset(z.enum(['true', 'false']).default('false').transform((value) => value === 'true')),
    /** Comma-separated emails of the accounts that may create communities. Unset lets any account. */
    PLATFORM_OWNER_EMAILS: z.string().default('').transform((value) => value.split(',').map((email) => email.trim().toLowerCase()).filter((email) => email !== '')),
    /** Comma-separated emails of the accounts that may open the server status page. Unset lets nobody. */
    STATUS_VIEWER_EMAILS: z.string().default('').transform((value) => value.split(',').map((email) => email.trim().toLowerCase()).filter((email) => email !== '')),
    /** Folder the nightly database backups are written to, read by the status page. Unset: ~/backups. */
    BACKUP_DIR: emptyAsUnset(z.string().min(1).optional()),
    COOKIE_SECURE: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    /** TMS registration app. Both unset disables the integration (its routes answer INTEGRATION_NOT_CONFIGURED). */
    TMS_API_BASE_URL: emptyAsUnset(z.string().url().optional()),
    TMS_API_PASSKEY: emptyAsUnset(z.string().min(1).optional()),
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
