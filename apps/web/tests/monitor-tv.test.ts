import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parse } from 'acorn';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GET } from '@/app/(monitor)/monitor/tv/route';

import nextConfig from '../next.config';

const script = readFileSync(join(__dirname, '../public/monitor-tv/app.js'), 'utf8');
const css = readFileSync(join(__dirname, '../public/monitor-tv/style.css'), 'utf8');
/** The code alone: comments may name what the code avoids. */
const withoutComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

interface MonitorTv {
  boardModel: (queue: unknown[], detail: unknown) => { shownId: string | null; shown: { id: string } | null; next: { id: string } | null };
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

  it('is where /monitor leads, so nobody has to pick the TV version by hand', async () => {
    expect(await nextConfig.redirects!()).toContainEqual({ source: '/monitor', destination: '/monitor/tv', permanent: false });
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

  it('shows the live match, turns to what is next the moment it ends (whichever news comes first), and names what is next', () => {
    const { boardModel, duration } = load(true);
    const live = summary('m1', 'IN_PROGRESS');
    const called = summary('m2', 'READY', { calledAt: '2026-12-04T08:00:00.000Z' });
    expect(boardModel([live, called], null)).toMatchObject({ shownId: 'm1', shown: { id: 'm1' }, next: { id: 'm2' } });
    const finished = detail('m1', 'COMPLETED', []);
    // The final score is in while the queue still lists it as playing: it is over.
    expect(boardModel([live, called], finished)).toMatchObject({ shownId: null, shown: null, next: { id: 'm2' } });
    // The queue no longer lists it: the same.
    expect(boardModel([called], finished)).toMatchObject({ shownId: null, shown: null, next: { id: 'm2' } });
    // The next one started: it takes over.
    expect(boardModel([summary('m2', 'IN_PROGRESS')], finished)).toMatchObject({ shownId: 'm2', next: null });
    // Nothing on court.
    expect(boardModel([], null)).toMatchObject({ shownId: null, shown: null, next: null });
    expect([duration(65_000), duration(3_725_000)]).toEqual(['1:05', '1:02:05']);
  });

  it('lights the points of the side that won the last rally, the game winner between games, and the match winner at the end', () => {
    const { markedSide } = load(true) as MonitorTv & { markedSide: (match: unknown) => string | null };
    const game = (homeScore: number, awayScore: number, status: string, extra: Record<string, unknown> = {}) => ({ setNumber: 1, homeScore, awayScore, status, winner: null, serviceState: null, ...extra });
    expect(markedSide(detail('m', 'IN_PROGRESS', [game(0, 0, 'IN_PROGRESS', { serviceState: { side: 'HOME', playerIndex: 0 } })]))).toBeNull();
    expect(markedSide(detail('m', 'IN_PROGRESS', [game(5, 7, 'IN_PROGRESS', { serviceState: { side: 'AWAY', playerIndex: 1 } })]))).toBe('away');
    expect(markedSide(detail('m', 'IN_PROGRESS', [game(25, 20, 'COMPLETED', { winner: 'HOME' })]))).toBe('home');
    expect(markedSide(detail('m', 'COMPLETED', [game(18, 25, 'COMPLETED', { winner: 'AWAY' })], { winnerTeamId: 'a' }))).toBe('away');
  });

  it('draws a relay as its cumulative points, with the segment and who is playing it', () => {
    const tv = load(true) as MonitorTv & {
      asBoard: (match: unknown) => { sets: unknown[]; context: { players: unknown; clubs: unknown } };
      gameLabel: (match: unknown) => string;
      sideNames: (match: unknown, side: string) => string[];
    };
    const match = (canScore: boolean) => detail('m', 'IN_PROGRESS', [], {
      context: context({ homeTeam: { id: 'h', displayName: 'PB Alfa' }, awayTeam: { id: 'a', displayName: 'PB Bravo' }, players: undefined, clubs: undefined }),
      relay: {
        state: { configuration: { checkpoints: [20, 40] }, segments: [{ segmentNumber: 1, homeLineup: ['h1'], awayLineup: ['a1'] }] },
        rosters: { home: [{ id: 'h1', name: 'Andi' }], away: [{ id: 'a1', name: 'Candra' }] },
        homeScore: 20, awayScore: 12, activeSegment: canScore ? 1 : 2, canScore,
      },
    });
    const playing = tv.asBoard(match(true));
    expect(playing.sets).toMatchObject([{ homeScore: 20, awayScore: 12 }]);
    expect(playing.context).toMatchObject({ players: { home: ['Andi'], away: ['Candra'] }, clubs: { home: ['PB Alfa'], away: ['PB Bravo'] } });
    expect(tv.gameLabel(playing)).toBe('SEGMEN 1 · TARGET 20');
    const between = tv.asBoard(match(false));
    expect(tv.sideNames(between, 'home')).toEqual(['PB Alfa']);
    expect(tv.gameLabel(between)).toBe('SEGMEN 2 · MENUNGGU PEMAIN');
  });

  it('gives the squad the big line and the three players the small one when three play a side', () => {
    const tv = load(true) as MonitorTv & { asBoard: (match: unknown) => { context: { players: unknown; clubs: unknown; trio: unknown } } };
    const squad = (side: string) => ['Andi', 'Budi', 'Citra'].map((name, index) => ({ id: `${side}${index}`, name: `${name} ${side}` }));
    const trio = tv.asBoard(detail('m', 'IN_PROGRESS', [], {
      context: context({ homeTeam: { id: 'h', displayName: 'PB Alfa' }, awayTeam: { id: 'a', displayName: 'PB Bravo' }, players: undefined, clubs: undefined }),
      relay: {
        state: { configuration: { checkpoints: [60] }, segments: [{ segmentNumber: 1, homeLineup: ['h0', 'h1', 'h2'], awayLineup: ['a0', 'a1'] }] },
        rosters: { home: squad('h'), away: squad('a') }, homeScore: 45, awayScore: 40, activeSegment: 1, canScore: true,
      },
    }));
    // Home has three on court, away a pair: each side is drawn as its own kind of line.
    expect(trio.context).toMatchObject({
      players: { home: ['PB Alfa'], away: ['Andi a', 'Budi a'] },
      clubs: { home: ['Andi h', 'Budi h', 'Citra h'], away: ['PB Bravo'] },
      trio: { home: true, away: false },
    });
  });

  it('labels the game in the header', () => {
    const { gameLabel } = load(true) as MonitorTv & { gameLabel: (match: unknown) => string };
    const game = (setNumber: number, status: string) => ({ setNumber, homeScore: 0, awayScore: 0, status, winner: null, serviceState: null });
    expect(gameLabel(detail('m', 'IN_PROGRESS', [game(1, 'IN_PROGRESS')]))).toBe('GIM 1');
    expect(gameLabel(detail('m', 'IN_PROGRESS', [game(1, 'COMPLETED')]))).toBe('GIM 1 SELESAI');
    expect(gameLabel(detail('m', 'COMPLETED', [game(1, 'COMPLETED'), game(2, 'COMPLETED')]))).toBe('SELESAI');
  });

  it('lets the names share the space there is, so a short name is never cut', () => {
    // A lit line hugs its names; a fixed or percentage limit per player cut "CAPLAN".
    expect(css).toMatch(/\.player\s*\{[^}]*flex:\s*0 1 auto[^}]*min-width:\s*0/);
    // The base rule (a player on the one-line layout) has no width limit of its own.
    expect(css).not.toMatch(/(?:^|\n)\.player\s*\{[^}]*max-width/);
  });

  it('makes the names and club as tall as the points box: names in the top three quarters, club in the last quarter', () => {
    const height = (selector: string) => new RegExp(`(?:^|\\n)${selector.replace(/\./g, '\\.')}\\s*\\{[^}]*?[{;\\s]height:\\s*([\\d.]+)vw`).exec(css)?.[1];
    expect(height('.points')).toBe('16');
    expect(height('.names')).toBe('16');
    expect(height('.club')).toBe('4');
    // Every name the same size, on one line in the 12vw above the club, narrowed the same
    // way, and cut by the space there is: nothing is measured or depends on its length.
    const name = /(?:^|\n)\.name\s*\{([^}]*)\}/.exec(css)![1]!;
    expect(name).toMatch(/font-size:\s*10\.4vw/);
    expect(name).toMatch(/transform:\s*scaleX\(0\.6\)/);
    expect(name).toMatch(/max-width:\s*166\.667%/);
    expect(10.4 * 1.05 + 2 * 0.54).toBeCloseTo(12, 1);
    expect(script).not.toContain('fitNames');
    expect(css).not.toMatch(/\.name\.two/);
    // Earlier games: smaller than the live points, in columns of one width so "15" "0" never reads "150".
    expect(css).toMatch(/\.games span\s*\{[^}]*width:\s*12\.5vw;[^}]*font-size:\s*10vw/);
  });

  it('writes names in capitals on one line, cut with an ellipsis when too long', () => {
    expect(css).toMatch(/\.name\s*\{[^}]*text-transform:\s*uppercase[^}]*white-space:\s*nowrap/);
    expect(css).toMatch(/\.player\s*\{[^}]*text-overflow:\s*ellipsis/);
    // Team 1 orange, team 2 green: only the names and the points box of the side that won
    // the last rally are filled with its colour, never the whole row.
    expect(css).toMatch(/\.side\.home\.on \.name, \.side\.home\.on \.points\s*\{[^}]*background:\s*#f97316/);
    expect(css).toMatch(/\.side\.away\.on \.name, \.side\.away\.on \.points\s*\{[^}]*background:\s*#16a34a/);
    expect(css).not.toMatch(/\.side\.(home|away)\.on\s*\{/);
  });

  describe('end to end against a fake server', () => {
    type Reply = { status: number; body: unknown };
    let routes: Record<string, Reply>;
    /** Long polling: when set, the pulse is held until the test answers it. */
    let pulse: ((url: string, respond: (reply: Reply) => void) => void) | null = null;
    let sent: { method: string; url: string; body: string | null; auth: string | null }[];
    let plays = 0;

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
        const respond = (reply: Reply) => setTimeout(() => {
          this.readyState = 4;
          this.status = reply.status;
          this.responseText = JSON.stringify(reply.body);
          this.onreadystatechange?.();
        }, 0);
        if (this.url.startsWith('/api/v1/realtime/pulse') && pulse) {
          pulse(this.url, respond);
          return;
        }
        respond(routes[`${this.method} ${this.url}`] ?? { status: 404, body: { error: { message: 'tidak ada' } } });
      }
    }

    beforeEach(() => {
      vi.useFakeTimers();
      sent = [];
      pulse = null;
      document.body.innerHTML = '<div id="monitor-tv"></div>';
      window.history.replaceState(null, '', '/monitor/tv?tournamentId=t1&courtId=court-1');
      vi.stubGlobal('XMLHttpRequest', FakeXhr);
      // jsdom plays no media; the keep-awake video only needs play() to exist.
      plays = 0;
      vi.spyOn(window.HTMLMediaElement.prototype, 'play').mockImplementation(() => { plays += 1; return Promise.resolve(); });
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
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

    it('lists each court to open, with every court at once and the modern monitor one step aside', async () => {
      window.history.replaceState(null, '', '/monitor/tv?tournamentId=t1');
      routes = { 'POST /api/v1/auth/refresh': { status: 200, body: { data: { accessToken: 'token-1' } } } };
      serve();
      load(false);
      await vi.advanceTimersByTimeAsync(50);
      expect([...document.querySelectorAll('a')].map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
        ['Court 1', '/monitor/tv?tournamentId=t1&courtId=court-1'],
        ['Semua lapangan dalam satu layar', '/monitor/tv?tournamentId=t1&courtId=all'],
        ['Semua turnamen', '/monitor/tv'],
        ['Buka versi modern', '/monitor/modern'],
      ]);
      // A remote starts on a court.
      expect(document.activeElement?.textContent).toBe('Court 1');
      // The list may be taller than the screen, so this page scrolls; and it is not a court
      // that stopped answering, so it is never reloaded under someone reading it.
      expect(document.documentElement.className).toBe('is-menu');
      expect(css).toMatch(/html\.is-menu, html\.is-menu body\s*\{[^}]*overflow:\s*auto/);
      const asked = sent.length;
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(sent).toHaveLength(asked);
    });

    const wall = (queues: Record<string, unknown[]>) => {
      window.history.replaceState(null, '', '/monitor/tv?tournamentId=t1&courtId=all');
      routes = {
        'POST /api/v1/auth/refresh': { status: 200, body: { data: { accessToken: 'token-1' } } },
        'GET /api/v1/scorer/courts': { status: 200, body: { data: [{ id: 't1', name: 'WBH', slug: 'wbh', timezone: 'Asia/Makassar', courts: Object.keys(queues).map((courtId, index) => ({ id: courtId, name: `Court ${index + 1}`, status: 'IN_USE' })) }] } },
      };
      for (const [courtId, queue] of Object.entries(queues)) routes[`GET /api/v1/scorer/tournaments/t1/courts/${courtId}/queue`] = { status: 200, body: { data: queue } };
    };
    const game = (homeScore: number, awayScore: number) => ({ setNumber: 1, homeScore, awayScore, status: 'IN_PROGRESS', winner: null, serviceState: null });
    const cells = () => [...document.querySelectorAll<HTMLElement>('.cell')];
    const points = (cell: Element) => [...cell.querySelectorAll('.points')].map((node) => node.textContent);

    it('puts every court that is playing on one screen, scaled to fit, and follows them over one live connection', async () => {
      wall({ 'court-1': [summary('m1', 'IN_PROGRESS')], 'court-2': [], 'court-3': [summary('m3', 'IN_PROGRESS')] });
      routes['GET /api/v1/scorer/matches/m1'] = { status: 200, body: { data: detail('m1', 'IN_PROGRESS', [game(3, 2)]) } };
      routes['GET /api/v1/scorer/matches/m3'] = { status: 200, body: { data: detail('m3', 'IN_PROGRESS', [game(9, 11)]) } };
      let respond: ((reply: { status: number; body: unknown }) => void) | null = null;
      pulse = (url, reply) => {
        if (url.includes('after=')) respond = reply;
        else reply({ status: 200, body: { data: { boot: 'b1', seq: 1, reset: false, events: [] } } });
      };
      load(false);
      await vi.advanceTimersByTimeAsync(100);

      // The idle court is left out; two courts share the screen side by side.
      expect(cells().map((cell) => cell.querySelector('.court')!.textContent)).toEqual(['Court 1', 'Court 3']);
      expect(cells().map((cell) => [cell.style.transform, cell.style.left, cell.style.top])).toEqual([['scale(0.5)', '0%', '25%'], ['scale(0.5)', '50%', '25%']]);
      expect(cells().map(points)).toEqual([['3', '2'], ['9', '11']]);
      expect(document.documentElement.className).toBe('');
      // One live connection for the tournament, not one per court.
      expect(sent.filter((call) => call.url.startsWith('/api/v1/realtime/pulse')).every((call) => !call.url.includes('courtId'))).toBe(true);

      // A point goes straight from the event to its court, without reading anything.
      const reads = () => sent.filter((call) => call.url.startsWith('/api/v1/scorer/')).length;
      const before = reads();
      respond!({ status: 200, body: { data: { boot: 'b1', seq: 2, reset: false, events: [{ type: 'match.changed', matchId: 'm3', revision: 4, score: { status: 'IN_PROGRESS', courtId: 'court-3', homeSetsWon: 0, awaySetsWon: 0, winnerTeamId: null, sets: [{ setNumber: 1, homeScore: 10, awayScore: 11, status: 'IN_PROGRESS', serviceState: null }] } }] } } });
      await vi.advanceTimersByTimeAsync(100);
      expect(cells().map(points)).toEqual([['3', '2'], ['10', '11']]);
      expect(reads()).toBe(before);
    });

    it('waits with the logos screen while no court is playing, and shows a court once it starts', async () => {
      wall({ 'court-1': [], 'court-2': [] });
      load(false);
      await vi.advanceTimersByTimeAsync(100);
      expect(text()).toContain('Menunggu pertandingan');
      expect(cells()).toHaveLength(0);

      routes['GET /api/v1/scorer/tournaments/t1/courts/court-2/queue'] = { status: 200, body: { data: [summary('m2', 'IN_PROGRESS')] } };
      routes['GET /api/v1/scorer/matches/m2'] = { status: 200, body: { data: detail('m2', 'IN_PROGRESS', [game(1, 0)]) } };
      await vi.advanceTimersByTimeAsync(31_000);
      // One court alone fills the screen.
      expect(cells().map((cell) => [cell.querySelector('.court')!.textContent, cell.style.transform])).toEqual([['Court 2', 'scale(1)']]);
    });

    it('stacks three courts as full-width strips on a wide screen, each with what comes next in its header', async () => {
      wall({ 'court-1': [summary('m1', 'IN_PROGRESS'), summary('m9', 'READY')], 'court-2': [summary('m2', 'IN_PROGRESS')], 'court-3': [summary('m3', 'IN_PROGRESS')] });
      for (const id of ['m1', 'm2', 'm3']) routes[`GET /api/v1/scorer/matches/${id}`] = { status: 200, body: { data: detail(id, 'IN_PROGRESS', [game(3, 2)]) } };
      const size = [window.innerWidth, window.innerHeight];
      Object.assign(window, { innerWidth: 1920, innerHeight: 1080 });
      try {
        load(false);
        await vi.advanceTimersByTimeAsync(100);
        expect(cells().map((cell) => [cell.className, cell.style.transform, Math.round(parseFloat(cell.style.top))])).toEqual([['cell strip', 'scale(1)', 0], ['cell strip', 'scale(1)', 33], ['cell strip', 'scale(1)', 67]]);
        expect(cells().map(points)).toEqual([['3', '2'], ['3', '2'], ['3', '2']]);
        expect(cells()[0]!.querySelector('.header .coming')!.textContent).toContain('Berikutnya · #1: Andi / Budi vs Candra / Dedi');
        // A narrower screen keeps the grid.
        Object.assign(window, { innerWidth: 1000 });
        await vi.advanceTimersByTimeAsync(1000);
        expect(cells().map((cell) => cell.className)).toEqual(['cell', 'cell', 'cell']);
      } finally {
        Object.assign(window, { innerWidth: size[0], innerHeight: size[1] });
      }
    });

    it('enters full screen and leaves it again with the same button, which hides while nobody moves', async () => {
      const page = document.documentElement;
      let full: Element | null = null;
      const turn = (element: Element | null) => () => { full = element; document.dispatchEvent(new Event('fullscreenchange')); return Promise.resolve(); };
      Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => full });
      Object.defineProperty(document, 'exitFullscreen', { configurable: true, value: turn(null) });
      Object.defineProperty(page, 'requestFullscreen', { configurable: true, value: turn(page) });
      try {
        load(false);
        await vi.advanceTimersByTimeAsync(100);
        const button = document.querySelector<HTMLButtonElement>('button.fullscreen')!;
        expect(button.textContent).toBe('Layar penuh');
        button.click();
        expect([full, button.textContent]).toEqual([page, 'Keluar layar penuh']);
        await vi.advanceTimersByTimeAsync(5000);
        expect(button.className).toContain('away');
        document.dispatchEvent(new Event('mousemove'));
        expect(button.className).not.toContain('away');
        button.click();
        expect([full, button.textContent]).toEqual([null, 'Layar penuh']);
      } finally {
        Reflect.deleteProperty(document, 'fullscreenElement');
        Reflect.deleteProperty(document, 'exitFullscreen');
        Reflect.deleteProperty(page, 'requestFullscreen');
      }
    });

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
      expect(document.querySelector('.court')!.textContent).toBe('Court 1');
      // The board is one screen: nothing to scroll.
      expect(document.documentElement.className).toBe('');
      // No category or round on the board: the court, the clock and the connection.
      expect(document.querySelector('.header')!.textContent).not.toContain('Grup 01');
      expect(document.querySelector('.clock')).not.toBeNull();
      expect(document.querySelector('.conn')!.textContent).toBe('Tersambung');
      // One line per pair, the club under it.
      expect([...document.querySelectorAll('.name')].map((node) => node.textContent)).toEqual(['Andi / Budi', 'Candra / Dedi']);
      expect([...document.querySelectorAll('.club')].map((node) => node.textContent)).toEqual(['PB ALFA', 'PB BRAVO']);
      // The game in the header; games won beside each side's points, not under the board.
      expect(document.querySelector('.game')!.textContent).toBe('GIM 2');
      // No box of their own: earlier games' points small beside the points.
      expect(document.querySelector('.won')).toBeNull();
      expect(document.querySelector('.status')).toBeNull();
      expect(text()).toContain('Dipanggil · #1: Andi / Budi vs Candra / Dedi');
      const points = [...document.querySelectorAll('.points')].map((node) => node.textContent);
      expect(points).toEqual(['12', '9']);
      const games = [...document.querySelectorAll('.games')].map((node) => node.textContent);
      expect(games).toEqual(['25', '20']);
      // The side that won the last rally (the side serving, away) has its whole row lit;
      // no single player is marked.
      expect([...document.querySelectorAll('.side')].map((node) => node.className)).toEqual(['side home', 'side away on']);
      expect(document.querySelector('.srv')).toBeNull();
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

      // The server stops answering: the board says so, in place of "Tersambung".
      routes['GET /api/v1/scorer/tournaments/t1/courts/court-1/queue'] = { status: 503, body: {} };
      await vi.advanceTimersByTimeAsync(5100);
      expect(document.querySelector('.conn')!.className).toBe('conn bad');
      expect(document.querySelector('.conn')!.textContent).toBe('Gangguan koneksi, mencoba lagi…');

      // The session is gone for good: the TV asks to sign in instead of showing old scores.
      routes['GET /api/v1/scorer/matches/m1'] = { status: 401, body: {} };
      routes['GET /api/v1/scorer/tournaments/t1/courts/court-1/queue'] = { status: 401, body: {} };
      routes['POST /api/v1/auth/refresh'] = { status: 401, body: {} };
      await vi.advanceTimersByTimeAsync(6000);
      expect(text()).toContain('Masuk dengan akun panitia atau wasit');
    });

    it('shows a point the moment the server reports it (long polling), with no extra read, and polls only as a safety net', async () => {
      routes = { 'POST /api/v1/auth/refresh': { status: 200, body: { data: { accessToken: 'token-3' } } } };
      serve();
      let held: ((reply: Reply) => void) | null = null;
      const asked: string[] = [];
      pulse = (url, respond) => {
        asked.push(url);
        // The first ask only learns where the feed stands; later ones wait for a change.
        if (!url.includes('after=')) respond({ status: 200, body: { data: { boot: 'b1', seq: 0, reset: false, events: [] } } });
        else held = respond;
      };
      load(false);
      await vi.advanceTimersByTimeAsync(50);
      expect([...document.querySelectorAll('.points')].map((node) => node.textContent)).toEqual(['12', '9']);
      // The waiting ask names this court and the matches to follow.
      const waiting = asked.at(-1)!;
      expect(waiting).toContain('wait=20');
      expect(waiting).toContain('courtId=court-1');
      expect(decodeURIComponent(waiting)).toContain('matchIds=m1,m2');
      const reads = () => sent.filter((call) => call.url === '/api/v1/scorer/matches/m1').length;
      const readsBefore = reads();

      // Home wins the rally: 13–9, home serving. The board follows at once from the event.
      held!({ status: 200, body: { data: { boot: 'b1', seq: 1, reset: false, events: [{
        version: 1, type: 'match.changed', tournamentId: 't1', categoryId: 'c1', matchId: 'm1', revision: 9, occurredAt: '2026-12-05T10:00:00.000Z',
        score: { status: 'IN_PROGRESS', courtId: 'court-1', homeSetsWon: 1, awaySetsWon: 0, winnerTeamId: null, updatedAt: '2026-12-05T10:00:00.000Z', sets: [
          { setNumber: 1, homeScore: 25, awayScore: 20, status: 'COMPLETED' },
          { setNumber: 2, homeScore: 13, awayScore: 9, status: 'IN_PROGRESS', serviceState: { side: 'HOME', playerIndex: 0 } },
        ] },
      }] } } });
      await vi.advanceTimersByTimeAsync(10);
      expect([...document.querySelectorAll('.points')].map((node) => node.textContent)).toEqual(['13', '9']);
      expect([...document.querySelectorAll('.side')].map((node) => node.className)).toEqual(['side home on', 'side away']);
      expect(reads()).toBe(readsBefore);
      // It asked again straight away, from the new cursor.
      expect(asked.at(-1)).toContain('after=1');

      // While live updates flow, the match is re-read only as a rare safety net.
      await vi.advanceTimersByTimeAsync(10_000);
      expect(reads()).toBe(readsBefore);
    });

    it('turns to the waiting screen the moment a match ends, without waiting for the next one to start', async () => {
      routes = { 'POST /api/v1/auth/refresh': { status: 200, body: { data: { accessToken: 'token-4' } } } };
      serve();
      let held: ((reply: Reply) => void) | null = null;
      pulse = (url, respond) => {
        if (!url.includes('after=')) respond({ status: 200, body: { data: { boot: 'b1', seq: 0, reset: false, events: [] } } });
        else held = respond;
      };
      load(false);
      await vi.advanceTimersByTimeAsync(50);
      expect(document.querySelectorAll('.points')).toHaveLength(2);

      // The last rally: the match is over. The queue has not been read again yet (and
      // still lists it as playing), and the next match has not started.
      held!({ status: 200, body: { data: { boot: 'b1', seq: 1, reset: false, events: [{
        version: 1, type: 'match.changed', tournamentId: 't1', categoryId: 'c1', matchId: 'm1', revision: 10, occurredAt: '2026-12-05T10:00:00.000Z',
        score: { status: 'COMPLETED', courtId: 'court-1', homeSetsWon: 2, awaySetsWon: 0, winnerTeamId: 'h', updatedAt: '2026-12-05T10:00:00.000Z', sets: [
          { setNumber: 1, homeScore: 25, awayScore: 20, status: 'COMPLETED' },
          { setNumber: 2, homeScore: 25, awayScore: 9, status: 'COMPLETED' },
        ] },
      }] } } });
      await vi.advanceTimersByTimeAsync(10);
      expect(document.querySelector('.points')).toBeNull();
      expect(document.querySelector('.idle-tournament')!.textContent).toBe('WBH');
      // The match called next, large: label and both pairs.
      expect(document.querySelector('.waiting-label')!.textContent).toBe('Court 1 · Dipanggil · #1');
      expect([...document.querySelectorAll('.waiting-team')].map((node) => node.textContent)).toEqual(['Andi / Budi', 'Candra / Dedi']);
      expect(document.querySelector('.footer')).toBeNull();
    });

    it('shows the tournament logos while waiting, keeps their nodes between redraws, and follows a change', async () => {
      routes = { 'POST /api/v1/auth/refresh': { status: 200, body: { data: { accessToken: 'token-l' } } } };
      serve();
      routes['GET /api/v1/scorer/tournaments/t1/courts/court-1/queue'] = { status: 200, body: { data: [] } };
      routes['GET /api/v1/scorer/tournaments/t1/logos'] = { status: 200, body: { data: [{ id: 'l1' }, { id: 'l2' }] } };
      for (const id of ['l1', 'l2']) routes[`GET /api/v1/scorer/tournaments/t1/logos/${id}`] = { status: 200, body: { data: { id, name: id, dataUrl: `data:image/png;base64,${id}` } } };
      // jsdom decodes no pictures: call them loaded, except the broken l2.
      vi.spyOn(window.HTMLImageElement.prototype, 'src', 'set').mockImplementation(function (this: HTMLImageElement, value: string) {
        this.setAttribute('src', value);
        if (!value.endsWith('l2')) setTimeout(() => this.onload?.(new Event('load')), 0);
      });
      let held: ((reply: Reply) => void) | null = null;
      pulse = (url, respond) => {
        if (!url.includes('after=')) respond({ status: 200, body: { data: { boot: 'b1', seq: 0, reset: false, events: [] } } });
        else held = respond;
      };
      load(false);
      await vi.advanceTimersByTimeAsync(50);
      const sources = () => [...document.querySelectorAll('img')].map((node) => node.getAttribute('src'));
      expect(sources()).toEqual(['data:image/png;base64,l1']);
      expect(text()).toBe('WBHCourt 1Menunggu pertandingan');
      const node = document.querySelector('img');
      await vi.advanceTimersByTimeAsync(31_000);
      expect(document.querySelector('img')).toBe(node);

      // The admin takes the logos away; the pictures already read are not asked again.
      routes['GET /api/v1/scorer/tournaments/t1/logos'] = { status: 200, body: { data: [] } };
      held!({ status: 200, body: { data: { boot: 'b1', seq: 1, reset: false, events: [{ version: 1, type: 'tournament.changed', tournamentId: 't1', occurredAt: '2026-12-10T10:00:00.000Z' }] } } });
      await vi.advanceTimersByTimeAsync(50);
      expect(sources()).toEqual([]);
      expect(sent.filter((call) => call.url.endsWith('/logos/l1'))).toHaveLength(1);
    });

    it('keeps the session when the network is down at start or mid-way, instead of asking to sign in', async () => {
      // Woken from sleep before the Wi-Fi is back: no answer at all.
      routes = { 'POST /api/v1/auth/refresh': { status: 0, body: null } };
      serve();
      load(false);
      await vi.advanceTimersByTimeAsync(10);
      expect(text()).toContain('Menyambung ulang ke server');
      expect(text()).not.toContain('Masuk dengan akun');

      // Back online: the saved session still works, with no sign-in.
      routes['POST /api/v1/auth/refresh'] = { status: 200, body: { data: { accessToken: 'token-3' } } };
      await vi.advanceTimersByTimeAsync(2100);
      expect([...document.querySelectorAll('.points')].map((node) => node.textContent)).toEqual(['12', '9']);

      // The token expires while the server is restarting: a retry, not a sign-in.
      routes['GET /api/v1/scorer/matches/m1'] = { status: 401, body: {} };
      routes['POST /api/v1/auth/refresh'] = { status: 502, body: {} };
      await vi.advanceTimersByTimeAsync(3000);
      expect(text()).not.toContain('Masuk dengan akun');
      routes['GET /api/v1/scorer/matches/m1'] = { status: 200, body: { data: live } };
      routes['POST /api/v1/auth/refresh'] = { status: 200, body: { data: { accessToken: 'token-4' } } };
      await vi.advanceTimersByTimeAsync(20000);
      expect(text()).not.toContain('Masuk dengan akun');
      expect([...document.querySelectorAll('.points')].map((node) => node.textContent)).toEqual(['12', '9']);
    });

    it('plays no video by default: a TV browser may lay it over the whole board', async () => {
      routes = { 'POST /api/v1/auth/refresh': { status: 200, body: { data: { accessToken: 'token-5' } } } };
      serve();
      load(false);
      await vi.advanceTimersByTimeAsync(3000);
      expect(document.querySelector('video')).toBeNull();
      expect(plays).toBe(0);
    });

    it('plays a tiny silent video to keep the TV awake, outside the board, only with &awake=1', async () => {
      routes = { 'POST /api/v1/auth/refresh': { status: 200, body: { data: { accessToken: 'token-5' } } } };
      serve();
      window.history.replaceState(null, '', '/monitor/tv?tournamentId=t1&courtId=court-1&awake=1');
      load(false);
      await vi.advanceTimersByTimeAsync(50);
      const video = document.querySelector<HTMLVideoElement>('video.awake')!;
      expect(video.getAttribute('src')).toBe('/monitor-tv/awake.mp4');
      expect(video.muted && video.loop).toBe(true);
      expect(document.getElementById('monitor-tv')!.contains(video)).toBe(false);
      expect(plays).toBeGreaterThan(0);
      // Redrawing the board leaves it alone.
      await vi.advanceTimersByTimeAsync(3000);
      expect(document.querySelectorAll('video.awake')).toHaveLength(1);
    });

    it('catches up at once after the TV slept, and reloads only a page that stopped getting answers', async () => {
      routes = { 'POST /api/v1/auth/refresh': { status: 200, body: { data: { accessToken: 'token-6' } } } };
      serve();
      const reload = vi.fn();
      vi.stubGlobal('location', { ...window.location, pathname: '/monitor/tv', search: '?tournamentId=t1&courtId=court-1', reload });
      load(false);
      await vi.advanceTimersByTimeAsync(50);
      const reads = () => sent.filter((call) => call.url.endsWith('/courts/court-1/queue')).length;

      // Asleep: timers stand still, then the clock jumps ahead by minutes.
      const before = reads();
      vi.setSystemTime(Date.now() + 10 * 60 * 1000);
      await vi.advanceTimersByTimeAsync(15000);
      expect(reads()).toBeGreaterThan(before);

      // Healthy, however long it has been up: no reload, not even with the court free.
      routes['GET /api/v1/scorer/tournaments/t1/courts/court-1/queue'] = { status: 200, body: { data: [summary('m2', 'READY')] } };
      routes['GET /monitor/tv?tournamentId=t1&courtId=court-1'] = { status: 200, body: {} };
      for (let hour = 0; hour < 3; hour += 1) {
        vi.setSystemTime(Date.now() + 61 * 60 * 1000);
        await vi.advanceTimersByTimeAsync(40000);
      }
      expect(reload).not.toHaveBeenCalled();

      // The server stops answering and the page cannot load either: it waits.
      const unavailable = { status: 502, body: {} };
      routes['GET /api/v1/scorer/tournaments/t1/courts/court-1/queue'] = unavailable;
      routes['GET /api/v1/scorer/matches/m1'] = unavailable;
      routes['GET /monitor/tv?tournamentId=t1&courtId=court-1'] = { status: 0, body: {} };
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
      expect(reload).not.toHaveBeenCalled();

      // The page loads again while the answers are still missing: it reloads itself.
      routes['GET /monitor/tv?tournamentId=t1&courtId=court-1'] = { status: 200, body: {} };
      await vi.advanceTimersByTimeAsync(31000);
      expect(reload).toHaveBeenCalled();
    });
  });
});
