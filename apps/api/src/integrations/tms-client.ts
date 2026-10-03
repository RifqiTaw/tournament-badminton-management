import { z } from 'zod';

import { fail } from '../application/errors.js';

/**
 * Client for the TMS registration app (https://tms.badminhub.my.id/api).
 *
 * TMS is an upstream system we do not control, so its payload is read leniently: an
 * event that does not parse is dropped, and each registration is kept as `unknown` and
 * parsed one by one later, so one malformed row is reported instead of failing the
 * whole sync. The passkey stays on the server and never appears in an error message.
 */

const nullableText = z.string().nullable().optional().transform((value) => value ?? null);
const isoDate = z
  .string()
  .nullable()
  .optional()
  .transform((value) => (value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null));

export const tmsPlayerSchema = z.object({
  id: z.number().int(),
  name: z.string().trim().min(1),
  gender: nullableText,
  community_id: z.number().int().nullable().optional().transform((value) => value ?? null),
  grade: z.object({ name: z.string() }).nullable().optional().transform((value) => value?.name ?? null),
  pivot: z.object({ role: z.string() }).nullable().optional(),
});
export type TmsPlayer = z.infer<typeof tmsPlayerSchema>;

export const tmsRegistrationSchema = z.object({
  id: z.number().int(),
  tournament_category_id: z.number().int(),
  team_name: nullableText,
  step: nullableText,
  status: nullableText,
  final_status: nullableText,
  community: z.object({ id: z.number().int(), name: z.string() }).nullable().optional().transform((value) => value ?? null),
  tournament_category: z.object({
    id: z.number().int(),
    name: z.string().trim().min(1),
    match_format: nullableText,
    order_index: z.number().int().nullable().optional().transform((value) => value ?? null),
  }),
  players: z.array(z.unknown()),
});
export type TmsRegistration = z.infer<typeof tmsRegistrationSchema>;

export const tmsEventSchema = z.object({
  id: z.number().int(),
  name: z.string().trim().min(1),
  description: nullableText,
  location: nullableText,
  start_date: isoDate,
  end_date: isoDate,
  registrations: z.array(z.unknown()).nullable().optional().transform((value) => value ?? []),
});
export type TmsEvent = z.infer<typeof tmsEventSchema>;

/**
 * TMS endpoints, as the TMS team describes them:
 *  - `GET /events` lists active events that have NOT been synced yet;
 *  - `POST /events/sync` only flags an event as synced in TMS's own table;
 *  - `POST /events/refresh` returns one event that HAS been synced (404 otherwise).
 */
export interface TmsClient {
  /** Active, not-yet-synced events, with their registrations. */
  listEvents(): Promise<TmsEvent[]>;
  /** An already-synced event's latest data, or null when TMS does not know it as synced. */
  refreshEvent(eventId: number): Promise<TmsEvent | null>;
  /** Flags the event as synced in TMS; it then leaves `listEvents` and is read via `refreshEvent`. */
  markSynced(eventId: number): Promise<void>;
}

export interface TmsClientOptions {
  readonly baseUrl: string;
  readonly passkey: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

/** Every event in `data` that parses; `data` may be one event or a list. */
function eventsIn(body: unknown): TmsEvent[] {
  const data = typeof body === 'object' && body !== null && 'data' in body ? (body as { data: unknown }).data : undefined;
  const candidates = Array.isArray(data) ? data : data === undefined || data === null ? [] : [data];
  return candidates.flatMap((candidate) => {
    const parsed = tmsEventSchema.safeParse(candidate);
    return parsed.success ? [parsed.data] : [];
  });
}

export function createTmsClient(options: TmsClientOptions): TmsClient {
  const fetchImpl = options.fetch ?? fetch;
  const baseUrl = options.baseUrl.replace(/\/+$/, '');

  /** The parsed JSON body, or `undefined` for a 404 when `notFoundIsEmpty`. */
  async function call(method: 'GET' | 'POST', path: string, body?: unknown, notFoundIsEmpty = false): Promise<unknown> {
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        method,
        headers: {
          Accept: 'application/json',
          'X-Passkey': options.passkey,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(options.timeoutMs ?? 20_000),
      });
    } catch (cause) {
      const reason = cause instanceof Error && cause.name === 'TimeoutError' ? 'did not answer in time' : 'could not be reached';
      fail('INTEGRATION_FAILED', `TMS ${reason}`, { path });
    }
    if (response.status === 401 || response.status === 403) fail('INTEGRATION_FAILED', 'TMS rejected the configured passkey', { path, status: response.status });
    if (response.status === 404 && notFoundIsEmpty) return undefined;
    if (!response.ok) fail('INTEGRATION_FAILED', `TMS answered HTTP ${response.status}`, { path, status: response.status });
    try {
      return await response.json();
    } catch {
      fail('INTEGRATION_FAILED', 'TMS returned a response that is not JSON', { path });
    }
  }

  return {
    async listEvents() {
      return eventsIn(await call('GET', '/events'));
    },
    async refreshEvent(eventId) {
      const body = await call('POST', '/events/refresh', { event_id: eventId }, true);
      if (body === undefined) return null;
      const event = eventsIn(body).find((candidate) => candidate.id === eventId);
      if (event === undefined) fail('INTEGRATION_FAILED', `TMS refresh returned data for event #${eventId} that this app cannot read`, { path: '/events/refresh' });
      return event;
    },
    async markSynced(eventId) {
      await call('POST', '/events/sync', { event_id: eventId });
    },
  };
}
