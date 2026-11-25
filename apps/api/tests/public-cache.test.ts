import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { noOpRealtimePublisher } from '../src/application/realtime-publisher.js';
import { createPublicCache, invalidatingPublisher } from '../src/middleware/public-cache.js';

/** A tiny app whose handler counts how often it really runs and answers with that count. */
function setup(options: { ttlMs?: number; now?: () => number } = {}) {
  const cache = createPublicCache(options);
  const calls = { count: 0 };
  const app = express();
  app.use((req, _res, next) => { req.requestId = `req-${calls.count}`; next(); });
  app.use('/public', cache.middleware);
  app.get('/public/match', (req, res) => {
    calls.count += 1;
    res.json({ data: { runs: calls.count, q: req.query['q'] ?? null }, meta: { requestId: req.requestId } });
  });
  app.get('/public/missing', (_req, res) => {
    calls.count += 1;
    res.status(404).json({ error: 'nope' });
  });
  app.post('/public/match', (_req, res) => {
    calls.count += 1;
    res.json({ data: { runs: calls.count } });
  });
  return { app, cache, calls };
}

describe('public response cache', () => {
  it('answers repeated requests from memory instead of running the handler again', async () => {
    const { app, calls } = setup();
    const first = await request(app).get('/public/match');
    const second = await request(app).get('/public/match');
    expect(first.headers['x-cache']).toBe('MISS');
    expect(second.headers['x-cache']).toBe('HIT');
    expect(second.body.data).toEqual(first.body.data);
    expect(calls.count).toBe(1);
  });

  it('keeps one answer per URL, query string included', async () => {
    const { app, calls } = setup();
    await request(app).get('/public/match?q=a');
    await request(app).get('/public/match?q=b');
    const again = await request(app).get('/public/match?q=a');
    expect(again.body.data.q).toBe('a');
    expect(calls.count).toBe(2);
  });

  it('gives every answer its own request id', async () => {
    const { app } = setup();
    const first = await request(app).get('/public/match');
    const second = await request(app).get('/public/match');
    expect(second.headers['x-cache']).toBe('HIT');
    expect(second.body.meta.requestId).not.toBe(first.body.meta.requestId);
  });

  it('forgets everything on invalidate, so the next request reads fresh data', async () => {
    const { app, cache, calls } = setup();
    await request(app).get('/public/match');
    cache.invalidate();
    const after = await request(app).get('/public/match');
    expect(after.headers['x-cache']).toBe('MISS');
    expect(after.body.data.runs).toBe(2);
    expect(calls.count).toBe(2);
  });

  it('does not store an answer that was computed while a change landed', async () => {
    const cache = createPublicCache();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const app = express();
    let runs = 0;
    app.use('/public', cache.middleware);
    app.get('/public/slow', async (_req, res) => {
      runs += 1;
      const snapshot = runs;
      await gate;
      res.json({ data: { snapshot } });
    });
    const pending = request(app).get('/public/slow').then((response) => response);
    await new Promise((resolve) => setTimeout(resolve, 20));
    cache.invalidate();
    release();
    await pending;
    const next = await request(app).get('/public/slow');
    expect(next.headers['x-cache']).toBe('MISS');
  });

  it('stops serving an answer once its time is up', async () => {
    let time = 1000;
    const { app, calls } = setup({ ttlMs: 3000, now: () => time });
    await request(app).get('/public/match');
    time += 2999;
    expect((await request(app).get('/public/match')).headers['x-cache']).toBe('HIT');
    time += 2;
    expect((await request(app).get('/public/match')).headers['x-cache']).toBe('MISS');
    expect(calls.count).toBe(2);
  });

  it('stores only successful GET answers', async () => {
    const { app, calls } = setup();
    await request(app).get('/public/missing');
    await request(app).get('/public/missing');
    await request(app).post('/public/match');
    await request(app).post('/public/match');
    expect(calls.count).toBe(4);
  });

  it('empties the cache before each realtime publication', async () => {
    const { app, cache, calls } = setup();
    const order: string[] = [];
    const publisher = invalidatingPublisher({
      ...noOpRealtimePublisher,
      matchChanged: async () => { order.push('published'); },
    }, () => { order.push('invalidated'); cache.invalidate(); });
    await request(app).get('/public/match');
    await publisher.matchChanged('match-1');
    expect(order).toEqual(['invalidated', 'published']);
    expect((await request(app).get('/public/match')).headers['x-cache']).toBe('MISS');
    expect(calls.count).toBe(2);
  });
});
