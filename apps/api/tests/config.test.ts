import { describe, expect, it } from 'vitest';

import { loadConfig } from '../src/config.js';

const requiredEnvironment = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://tournament:tournament@localhost:5434/tournament_test',
  JWT_SECRET: 'test-secret-that-is-longer-than-thirty-two-characters',
};

describe('API port configuration', () => {
  it('uses the hosting-provided PORT when present', () => {
    expect(loadConfig({ ...requiredEnvironment, PORT: '4567', API_PORT: '3000' }).PORT).toBe(4567);
  });

  it('falls back to the local API_PORT', () => {
    expect(loadConfig({ ...requiredEnvironment, API_PORT: '3000' }).PORT).toBe(3000);
  });

  it('defaults the local API port to 3000', () => {
    expect(loadConfig(requiredEnvironment).PORT).toBe(3000);
  });

  it('rejects an invalid hosting-provided PORT instead of silently falling back', () => {
    expect(() => loadConfig({ ...requiredEnvironment, PORT: 'not-a-port', API_PORT: '3000' })).toThrow();
  });
});
