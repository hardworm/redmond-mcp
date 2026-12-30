/**
 * Конфигурация из переменных окружения по образцу redmine-mcp-server
 * (design.md §2.5).
 */
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parsePairTokenHex } from './protocol/auth.js';
import type { LogLevel } from './logger.js';

export interface SkykettleConfig {
  mac?: string;
  name?: string;
  readOnly: boolean;
  allowPattern?: RegExp;
  denyPattern?: RegExp;
  pairToken?: Buffer;
  timeoutMs: number;
  enableRaw: boolean;
  commandMapFile?: string;
  logLevel: LogLevel;
  /** Ожидаемый ATT MTU (используется до определения из стека). */
  attMtu: number;
  stateFile: string;
  scanTimeoutMs: number;
}

function bool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}

function compilePattern(envName: string, value: string | undefined): RegExp | undefined {
  if (!value) return undefined;
  try {
    return new RegExp(value);
  } catch {
    throw new Error(`${envName}: некорректное регулярное выражение "${value}"`);
  }
}

export function parseConfig(env: NodeJS.ProcessEnv = process.env): SkykettleConfig {
  const mac = env.SKYKETTLE_MAC?.trim() || undefined;
  const name = env.SKYKETTLE_NAME?.trim() || undefined;
  if (!mac && !name) {
    throw new Error(
      'Не задано устройство: укажите SKYKETTLE_MAC (AA:BB:CC:DD:EE:FF) ' +
        'или SKYKETTLE_NAME (подстрока имени чайника)',
    );
  }
  const timeoutMs = Number(env.SKYKETTLE_MCP_TIMEOUT_MS ?? 3000);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error(`SKYKETTLE_MCP_TIMEOUT_MS должен быть положительным числом, получено "${env.SKYKETTLE_MCP_TIMEOUT_MS}"`);
  }
  const attMtu = Number(env.SKYKETTLE_MCP_ATT_MTU ?? 23);
  if (!Number.isFinite(attMtu) || attMtu < 23 || attMtu > 517) {
    throw new Error(`SKYKETTLE_MCP_ATT_MTU должен быть в диапазоне 23..517, получено "${env.SKYKETTLE_MCP_ATT_MTU}"`);
  }
  const logLevel = (env.SKYKETTLE_MCP_LOG_LEVEL as LogLevel) ?? 'info';
  if (!['debug', 'info', 'warn', 'error'].includes(logLevel)) {
    throw new Error(`SKYKETTLE_MCP_LOG_LEVEL: неизвестный уровень "${logLevel}"`);
  }
  return {
    mac,
    name,
    readOnly: bool(env.SKYKETTLE_MCP_READ_ONLY, false),
    allowPattern: compilePattern('SKYKETTLE_MCP_TOOLS_ALLOW_PATTERN', env.SKYKETTLE_MCP_TOOLS_ALLOW_PATTERN),
    denyPattern: compilePattern('SKYKETTLE_MCP_TOOLS_DENY_PATTERN', env.SKYKETTLE_MCP_TOOLS_DENY_PATTERN),
    pairToken: env.SKYKETTLE_MCP_PAIR_TOKEN ? parsePairTokenHex(env.SKYKETTLE_MCP_PAIR_TOKEN) : undefined,
    timeoutMs,
    enableRaw: bool(env.SKYKETTLE_MCP_ENABLE_RAW, false),
    commandMapFile: env.SKYKETTLE_COMMAND_MAP_FILE?.trim() || undefined,
    logLevel,
    attMtu,
    stateFile: env.SKYKETTLE_MCP_STATE_FILE?.trim() || join(homedir(), '.config', 'skykettle-mcp', 'state.json'),
    scanTimeoutMs: Number(env.SKYKETTLE_MCP_SCAN_TIMEOUT_MS ?? 7000),
  };
}
