import { describe, expect, it } from 'vitest';
import { buildServer, buildToolDefs, isVisible } from '../src/mcp/server.js';
import type { SkykettleConfig } from '../src/config.js';
import type { KettleService } from '../src/domain/kettleService.js';
import { createLogger } from '../src/logger.js';
import { parseConfig } from '../src/config.js';

const service = {} as unknown as KettleService;
const log = createLogger('error', { write: () => true } as never);

const config = (env: NodeJS.ProcessEnv): SkykettleConfig =>
  parseConfig({ SKYKETTLE_MAC: 'AA:BB:CC:DD:EE:FF', ...env });

describe('каталог инструментов', () => {
  it('полный набор — 10 инструментов', () => {
    expect(buildToolDefs(service).map((t) => t.name)).toEqual([
      'skykettle_scan',
      'skykettle_connect',
      'skykettle_disconnect',
      'skykettle_status',
      'skykettle_start_boil',
      'skykettle_stop',
      'skykettle_set_temperature',
      'skykettle_set_sound',
      'skykettle_set_light',
      'skykettle_send_raw',
    ]);
  });

  it('send_raw скрыт по умолчанию (spec: «Raw-команда отключена по умолчанию»)', () => {
    const { visibleNames } = buildServer(config({}), service, log);
    expect(visibleNames).not.toContain('skykettle_send_raw');
    expect(visibleNames).toHaveLength(9);
  });

  it('send_raw доступен при SKYKETTLE_MCP_ENABLE_RAW=true', () => {
    const { visibleNames } = buildServer(config({ SKYKETTLE_MCP_ENABLE_RAW: 'true' }), service, log);
    expect(visibleNames).toContain('skykettle_send_raw');
  });

  it('READ_ONLY: только scan/connect/disconnect/status (spec-сценарий)', () => {
    const { visibleNames } = buildServer(config({ SKYKETTLE_MCP_READ_ONLY: 'true' }), service, log);
    expect(visibleNames).toEqual([
      'skykettle_scan',
      'skykettle_connect',
      'skykettle_disconnect',
      'skykettle_status',
    ]);
  });

  it('deny-паттерн ^skykettle_set_ скрывает set_* (spec-сценарий)', () => {
    const { visibleNames } = buildServer(
      config({ SKYKETTLE_MCP_TOOLS_DENY_PATTERN: '^skykettle_set_' }),
      service,
      log,
    );
    for (const name of ['skykettle_set_temperature', 'skykettle_set_sound', 'skykettle_set_light']) {
      expect(visibleNames).not.toContain(name);
    }
    expect(visibleNames).toContain('skykettle_start_boil');
  });

  it('allow-паттерн оставляет только совпадающие', () => {
    const { visibleNames } = buildServer(
      config({ SKYKETTLE_MCP_TOOLS_ALLOW_PATTERN: '^skykettle_(scan|status)$' }),
      service,
      log,
    );
    expect(visibleNames).toEqual(['skykettle_scan', 'skykettle_status']);
  });

  it('deny имеет приоритет над allow', () => {
    const cfg = config({
      SKYKETTLE_MCP_TOOLS_ALLOW_PATTERN: '^skykettle_status$',
      SKYKETTLE_MCP_TOOLS_DENY_PATTERN: 'status',
    });
    expect(isVisible(buildToolDefs(service).find((t) => t.name === 'skykettle_status')!, cfg)).toBe(false);
  });

  it('READ_ONLY + raw: send_raw недоступен и как мутирующий', () => {
    const cfg = config({ SKYKETTLE_MCP_READ_ONLY: 'true', SKYKETTLE_MCP_ENABLE_RAW: 'true' });
    const { visibleNames } = buildServer(cfg, service, log);
    expect(visibleNames).not.toContain('skykettle_send_raw');
  });
});
