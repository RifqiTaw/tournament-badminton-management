import { describe, expect, it } from 'vitest';

import { categoryCode, normaliseEvent, slugify } from '../src/application/tms-sync-service.js';
import { createTmsClient, tmsEventSchema } from '../src/integrations/tms-client.js';

const PASSKEY = 'test-passkey';

function fakeFetch(answer: (url: string, init: RequestInit) => { status: number; body: unknown }) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, init });
    const { status, body } = answer(url, init);
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const sampleEvent = { id: 1, name: 'PB Bedahulu Anniversary', location: 'Wijanto Badminton Hall', start_date: '2026-08-20', end_date: '2026-08-22', registrations: [] };

describe('TMS client', () => {
  it('sends the passkey and reads the event list, dropping events it cannot read', async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({ status: 200, body: { status: 'success', data: [sampleEvent, { id: 'broken' }] } }));
    const client = createTmsClient({ baseUrl: 'https://tms.example/api/', passkey: PASSKEY, fetch: fetchImpl });
    const events = await client.listEvents();
    expect(events.map((event) => event.id)).toEqual([1]);
    expect(calls[0]!.url).toBe('https://tms.example/api/events');
    expect(new Headers(calls[0]!.init.headers).get('X-Passkey')).toBe(PASSKEY);
  });

  it('treats a refresh 404 as "not synced yet" and reads a synced event', async () => {
    const missing = createTmsClient({ baseUrl: 'https://tms.example/api', passkey: PASSKEY, fetch: fakeFetch(() => ({ status: 404, body: { status: 'error', message: 'Event not found, inactive, or not yet synchronized.' } })).fetchImpl });
    expect(await missing.refreshEvent(1)).toBeNull();

    const { fetchImpl, calls } = fakeFetch(() => ({ status: 200, body: { status: 'success', data: sampleEvent } }));
    const found = createTmsClient({ baseUrl: 'https://tms.example/api', passkey: PASSKEY, fetch: fetchImpl });
    expect((await found.refreshEvent(1))?.name).toBe('PB Bedahulu Anniversary');
    expect(calls[0]!.init.method).toBe('POST');
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ event_id: 1 });
  });

  it('fails clearly without leaking the passkey', async () => {
    const rejected = createTmsClient({ baseUrl: 'https://tms.example/api', passkey: PASSKEY, fetch: fakeFetch(() => ({ status: 401, body: {} })).fetchImpl });
    const error = await rejected.listEvents().catch((cause: unknown) => cause as { code: string; message: string });
    expect(error).toMatchObject({ code: 'INTEGRATION_FAILED', message: 'TMS menolak passkey yang dipasang' });
    expect(JSON.stringify(error)).not.toContain(PASSKEY);

    const unreachable = createTmsClient({ baseUrl: 'https://tms.example/api', passkey: PASSKEY, fetch: (async () => { throw new TypeError('fetch failed'); }) as typeof fetch });
    await expect(unreachable.markSynced(1)).rejects.toMatchObject({ code: 'INTEGRATION_FAILED', message: 'TMS tidak bisa dihubungi' });
  });
});

describe('TMS data conversion', () => {
  it('derives category codes and slugs that pass this app\'s rules', () => {
    expect(categoryCode('Grade B - Ganda Umum')).toBe('B_GU');
    expect(categoryCode('Open - Ganda Umum')).toBe('OPEN_GU');
    expect(categoryCode('Tunggal Putra')).toBe('TUNGGA');
    expect(slugify('WBH Smash Battle Championship 2026')).toBe('wbh-smash-battle-championship-2026');
    expect(slugify('PB Bedahulu — 2ND Anniversary!')).toBe('pb-bedahulu-2nd-anniversary');
  });

  it('imports confirmed registrations only and reports unusable ones instead of guessing', () => {
    const category = { id: 20, name: 'Grade B - Ganda Umum', match_format: 'double' };
    const person = (id: number, role: string) => ({ id, name: `P${id}`, pivot: { role } });
    const event = tmsEventSchema.parse({
      ...sampleEvent,
      registrations: [
        { id: 1, tournament_category_id: 20, step: 'paid', final_status: 'confirmed', tournament_category: category, players: [person(2, 'player_2'), person(1, 'player_1')] },
        { id: 2, tournament_category_id: 20, step: 'waiting payment', final_status: 'confirmed', tournament_category: category, players: [person(3, 'player_1'), person(4, 'player_2')] },
        { id: 3, tournament_category_id: 20, step: 'paid', final_status: 'pending', tournament_category: category, players: [person(5, 'player_1'), person(6, 'player_2')] },
        { id: 4, tournament_category_id: 20, step: 'paid', final_status: 'confirmed', tournament_category: category, players: [person(7, 'player_1')] },
        { id: 5, tournament_category_id: 20, step: 'paid', final_status: 'confirmed', tournament_category: { ...category, id: 21, match_format: 'mixed?' }, players: [] },
        { id: 6, tournament_category_id: 20, step: 'waiting payment', final_status: 'confirmed', tournament_category: category, players: [person(1, 'player_1'), person(8, 'player_2')] },
        { id: 7, broken: true },
      ],
    });
    const normal = normaliseEvent(event);
    expect(normal.registrations.map((registration) => [registration.externalId, registration.paid, registration.players.map((player) => player.id)])).toEqual([
      [1, true, [1, 2]],
      [2, false, [3, 4]],
    ]);
    expect(normal.skipped.map((entry) => entry.registrationId)).toEqual([4, 5, 6, 7]);
    expect(normal.skipped.find((entry) => entry.registrationId === 6)?.reason).toContain('sudah ada di pendaftaran TMS #1');
    expect(normal).toMatchObject({ confirmed: 5, paid: 3 });
  });

  it('ignores payment when a player is in two confirmed registrations: the older one wins', () => {
    const category = { id: 20, name: 'Grade B - Ganda Umum', match_format: 'double' };
    const person = (id: number, role: string) => ({ id, name: `P${id}`, pivot: { role } });
    const event = tmsEventSchema.parse({
      ...sampleEvent,
      registrations: [
        { id: 10, tournament_category_id: 20, step: 'waiting payment', final_status: 'confirmed', tournament_category: category, players: [person(1, 'player_1'), person(2, 'player_2')] },
        { id: 11, tournament_category_id: 20, step: 'paid', final_status: 'confirmed', tournament_category: category, players: [person(1, 'player_1'), person(3, 'player_2')] },
      ],
    });
    const normal = normaliseEvent(event);
    expect(normal.registrations.map((registration) => registration.externalId)).toEqual([10]);
    expect(normal.skipped.map((entry) => entry.registrationId)).toEqual([11]);
  });
});
