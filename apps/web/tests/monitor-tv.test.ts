import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parse } from 'acorn';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GET } from '@/app/(monitor)/monitor/tv/route';

const script = readFileSync(join(__dirname, '../public/monitor-tv/app.js'), 'utf8');
const css = readFileSync(join(__dirname, '../public/monitor-tv/style.css'), 'utf8');
/** The code alone: comments may name what the code avoids. */
const withoutComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

interface MonitorTv {
  boardModel: (queue: unknown[], detail: unknown, previousId: string | null) => { shownId: string | null; shown: { id: string } | null; next: { id: string } | null };
  duration: (ms: number) => string;
}

const context = (overrides: Record<string, unknown> = {}) => ({
  tournament: { id: 't1', name: 'WBH', slug: 'wbh' },
  category: { id: 'c1', name: 'Grade C', code: 'C' },
  court: { id: 'court-1', name: 'Court 1' },
  homeTeam: { id: 'h', displayName: 'Andi / Budi' },
  awayTeam: { id: 'a', displayName: 'Candra / Dedi' },
  tie: null,
  lineup: null,
  players: { home: ['Andi', 'Budi'], away: ['Candra', 'Dedi'] },
  clubs: { home: ['PB ALFA'], away: ['PB BRAVO'] },
  ...overrides,
});
const summary = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
  id, status, roundLabel: 'Grup 01 · Putaran 1', matchNumber: 1, homeTeamId: 'h', awayTeamId: 'a', calledAt: null, scheduledAt: null, context: context(), ...extra,
});
const detail = (id: string, status: string, sets: unknown[], extra: Record<string, unknown> = {}) => ({
  ...summary(id, status), revision: 3, homeSetsWon: 0, awaySetsWon: 0, winnerTeamId: null, startedAt: '2026-12-04T08:00:00.000Z', completedAt: null, sets, ...extra,
});

function load(noStart: boolean) {
  (window as unknown as { MONITOR_TV_NO_START?: boolean }).MONITOR_TV_NO_START = noStart;
  // The script is plain ES5 for old TVs; run it as the page would.
  new Function(script)();
  return (window as unknown as { MonitorTv: MonitorTv }).MonitorTv;
}

describe('TV court monitor', () => {
  it('is ES5 that old TV browsers can run, with no modern browser APIs', () => {
    expect(() => parse(script, { ecmaVersion: 5 })).not.toThrow();
    for (const modern of [/\bfetch\(/, /\bPromise\b/, /\.find\(/, /\.includes\(/, /Object\.assign/, /\.forEach\(/, /\bclassList\b/]) {
      expect(withoutComments(script)).not.toMatch(modern);
    }
  });

  it('uses CSS that old engines understand', () => {
    for (const modern of [/oklch/i, /var\(/, /@layer/, /display:\s*grid/, /color-mix/, /@property/, /\binset:/, /\bgap:/]) {
      expect(withoutComments(css)).not.toMatch(modern);
    }
  });

  it('serves a plain page, never cached, without the main app', async () => {
    const response = GET();
    expect(response.headers.get('Content-Type')).toContain('text/html');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const html = await response.text();
    expect(html).toMatch(/<script src="\/monitor-tv\/app\.js\?v=\d+"><\/script>/);
    expect(html).toMatch(/href="\/monitor-tv\/style\.css\?v=\d+"/);
    expect(html).not.toContain('_next');
  });

  it('shows the live match, keeps a finished result up until the next starts, and names what is next', () => {
    const { boardModel, duration } = load(true);
    const live = summary('m1', 'IN_PROGRESS');
    const called = summary('m2', 'READY', { calledAt: '2026-12-04T08:00:00.000Z' });
    expect(boardModel([live, called], null, null)).toMatchObject({ shownId: 'm1', shown: { id: 'm1' }, next: { id: 'm2' } });
    const finished = detail('m1', 'COMPLETED', []);
    // The finished match left the queue: its result stays up.
    expect(boardModel([called], finished, 'm1')).toMatchObject({ shownId: 'm1', shown: { id: 'm1' }, next: { id: 'm2' } });
    // The next one started: it takes over.
    expect(boardModel([summary('m2', 'IN_PROGRESS')], finished, 'm1')).toMatchObject({ shownId: 'm2', next: null });
    // Nothing on court.
    expect(boardModel([], null, null)).toMatchObject({ shownId: null, shown: null, next: null });
    expect([duration(65_000), duration(3_725_000)]).toEqual(['1:05', '1:02:05']);
  });

  describe('end to end against a fake server', () => {
    type Reply = { status: number; body: unknown };
    let routes: Record<string, Reply>;
    let sent: { method: string; url: string; body: string | null; auth: string | null }[];

    class FakeXhr {
      readyState = 0;
      status = 0;
      responseText = '';
      timeout = 0;
      withCredentials = false;
      onreadystatechange: (() => void) | null = null;
      ontimeout: (() => void) | null = null;
      private method = '';
      private url = '';
      private headers: Record<string, string> = {};
      open(method: string, url: string) { this.method = method; this.url = url; }
      setRequestHeader(name: string, value: string) { this.headers[name.toLowerCase()] = value; }
      getResponseHeader() { return null; }
      send(body: string | null) {
        sent.push({ method: this.method, url: this.url, body, auth: this.headers.authorization ?? null });
        const reply = routes[`${this.method} ${this.url}`] ?? { status: 404, body: { error: { message: 'tidak ada' } } };
        setTimeout(() => {
          this.readyState = 4;
          this.status = reply.status;
          this.responseText = JSON.stringify(reply.body);
          this.onreadystatechange?.();
        }, 0);
      }
    }

    beforeEach(() => {
      vi.useFakeTimers();
      sent = [];
      document.body.innerHTML = '<div id="monitor-tv"></div>';
      window.history.replaceState(null, '', '/monitor/tv?tournamentId=t1&courtId=court-1');
      vi.stubGlobal('XMLHttpRequest', FakeXhr);
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });

    const live = detail('m1', 'IN_PROGRESS', [
      { setNumber: 1, homeScore: 25, awayScore: 20, status: 'COMPLETED', winner: 'HOME', serviceState: null },
      { setNumber: 2, homeScore: 12, awayScore: 9, status: 'IN_PROGRESS', winner: null, serviceState: { side: 'AWAY', playerIndex: 1 } },
    ], { homeSetsWon: 1 });
    const serve = () => {
      routes['GET /api/v1/scorer/tournaments/t1/courts/court-1/queue'] = { status: 200, body: { data: [summary('m1', 'IN_PROGRESS'), summary('m2', 'READY', { calledAt: '2026-12-04T08:00:00.000Z' })] } };
      routes['GET /api/v1/scorer/matches/m1'] = { status: 200, body: { data: live } };
      routes['GET /api/v1/scorer/courts'] = { status: 200, body: { data: [{ id: 't1', name: 'WBH', slug: 'wbh', timezone: 'Asia/Makassar', courts: [{ id: 'court-1', name: 'Court 1', status: 'IN_USE' }] }] } };
    };
    const text = () => document.getElementById('monitor-tv')!.textContent ?? '';

    it('asks to sign in when there is no session, then shows the court with live points, games, clubs, server and what is next', async () => {
      routes = {
        'POST /api/v1/auth/refresh': { status: 401, body: { error: { message: 'Sesi berakhir' } } },
        'POST /api/v1/auth/login': { status: 200, body: { data: { accessToken: 'token-1' } } },
      };
      serve();
      load(false);
      await vi.advanceTimersByTimeAsync(10);
      expect(text()).toContain('Masuk dengan akun panitia atau wasit');

      const email = document.querySelector<HTMLInputElement>('input[name=email]')!;
      const password = document.querySelector<HTMLInputElement>('input[name=password]')!;
      email.value = 'panitia@example.test';
      password.value = 'rahasia-panitia';
      document.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
      await vi.advanceTimersByTimeAsync(50);

      expect(JSON.parse(sent.find((call) => call.url === '/api/v1/auth/login')!.body!)).toEqual({ email: 'panitia@example.test', password: 'rahasia-panitia' });
      expect(sent.filter((call) => call.url.startsWith('/api/v1/scorer/')).every((call) => call.auth === 'Bearer token-1')).toBe(true);
      expect(text()).toContain('Court 1');
      expect(text()).toContain('Grade C · Grup 01 · Putaran 1 · #1');
      expect(text()).toContain('Andi');
      expect(text()).toContain('PB BRAVO');
      expect(text()).toContain('Gim 2 · gim 1–0');
      expect(text()).toContain('Dipanggil · #1: Andi / Budi vs Candra / Dedi');
      const points = [...document.querySelectorAll('.points')].map((node) => node.textContent);
      expect(points).toEqual(['12', '9']);
      const games = [...document.querySelectorAll('.games')].map((node) => node.textContent);
      expect(games).toEqual(['25', '20']);
      // The serving player is marked: away, second player.
      const away = document.querySelectorAll('.side')[1]!;
      expect(away.querySelectorAll('.name')[1]!.querySelector('.serve')).not.toBeNull();
      expect(document.querySelectorAll('.serve')).toHaveLength(1);
    });

    it('starts straight away with a saved session, follows the score, and signs in again when the session ends', async () => {
      routes = { 'POST /api/v1/auth/refresh': { status: 200, body: { data: { accessToken: 'token-2' } } } };
      serve();
      load(false);
      await vi.advanceTimersByTimeAsync(50);
      expect([...document.querySelectorAll('.points')].map((node) => node.textContent)).toEqual(['12', '9']);

      routes['GET /api/v1/scorer/matches/m1'] = { status: 200, body: { data: { ...live, revision: 4, sets: [live.sets[0], { ...(live.sets[1] as object), homeScore: 13 }] } } };
      await vi.advanceTimersByTimeAsync(2600);
      expect([...document.querySelectorAll('.points')].map((node) => node.textContent)).toEqual(['13', '9']);

      // The session is gone for good: the TV asks to sign in instead of showing old scores.
      routes['GET /api/v1/scorer/matches/m1'] = { status: 401, body: {} };
      routes['GET /api/v1/scorer/tournaments/t1/courts/court-1/queue'] = { status: 401, body: {} };
      routes['POST /api/v1/auth/refresh'] = { status: 401, body: {} };
      await vi.advanceTimersByTimeAsync(6000);
      expect(text()).toContain('Masuk dengan akun panitia atau wasit');
    });
  });
});
