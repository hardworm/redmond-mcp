import { describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.js';

describe('parseConfig', () => {
  it('требует MAC или NAME', () => {
    expect(() => parseConfig({})).toThrow('SKYKETTLE_MAC');
  });

  it('разумные значения по умолчанию', () => {
    const cfg = parseConfig({ SKYKETTLE_MAC: 'AA:BB:CC:DD:EE:FF' });
    expect(cfg.mac).toBe('AA:BB:CC:DD:EE:FF');
    expect(cfg.readOnly).toBe(false);
    expect(cfg.enableRaw).toBe(false);
    expect(cfg.timeoutMs).toBe(3000);
    expect(cfg.attMtu).toBe(23);
    expect(cfg.pairToken).toBeUndefined();
  });

  it('READ_ONLY и raw', () => {
    const cfg = parseConfig({
      SKYKETTLE_NAME: 'SkyKettle',
      SKYKETTLE_MCP_READ_ONLY: 'true',
      SKYKETTLE_MCP_ENABLE_RAW: '1',
    });
    expect(cfg.readOnly).toBe(true);
    expect(cfg.enableRaw).toBe(true);
    expect(cfg.name).toBe('SkyKettle');
  });

  it('фиксированный pairToken из hex', () => {
    const cfg = parseConfig({
      SKYKETTLE_MAC: 'AA:BB:CC:DD:EE:FF',
      SKYKETTLE_MCP_PAIR_TOKEN: '0011223344556677',
    });
    expect(cfg.pairToken?.toString('hex')).toBe('0011223344556677');
  });

  it('некорректные значения дают понятные ошибки', () => {
    expect(() => parseConfig({ SKYKETTLE_MAC: 'x', SKYKETTLE_MCP_TIMEOUT_MS: 'abc' })).toThrow('TIMEOUT');
    expect(() => parseConfig({ SKYKETTLE_MAC: 'x', SKYKETTLE_MCP_ATT_MTU: '999' })).toThrow('MTU');
    expect(() =>
      parseConfig({ SKYKETTLE_MAC: 'x', SKYKETTLE_MCP_TOOLS_DENY_PATTERN: '([unclosed' }),
    ).toThrow('DENY_PATTERN');
    expect(() => parseConfig({ SKYKETTLE_MAC: 'x', SKYKETTLE_MCP_LOG_LEVEL: 'trace' })).toThrow('LOG_LEVEL');
  });
});
