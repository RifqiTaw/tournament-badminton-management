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

describe('trusted proxy configuration', () => {
  const trust = (value: string | undefined) => loadConfig({ ...requiredEnvironment, ...(value === undefined ? {} : { TRUST_PROXY: value }) }).TRUST_PROXY;

  it('trusts nothing by default, so no forwarded header is believed', () => {
    expect(trust(undefined)).toBe(false);
    expect(trust('')).toBe(false);
    expect(trust('false')).toBe(false);
    expect(trust('0')).toBe(false);
  });

  it('accepts a hop count or an explicit list of proxy addresses', () => {
    expect(trust('1')).toBe(1);
    expect(trust('2')).toBe(2);
    expect(trust('10.0.0.0/8, 192.168.1.5')).toEqual(['10.0.0.0/8', '192.168.1.5']);
    expect(trust('loopback')).toEqual(['loopback']);
  });

  it('refuses "true" and nonsense, which would trust any caller\'s header', () => {
    expect(() => trust('true')).toThrow(/TRUST_PROXY/);
    expect(() => trust('99')).toThrow(/TRUST_PROXY/);
    expect(() => trust('everyone')).toThrow(/TRUST_PROXY/);
    expect(() => trust('1.2.3.4; drop')).toThrow(/TRUST_PROXY/);
  });
});
