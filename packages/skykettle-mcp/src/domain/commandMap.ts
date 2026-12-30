/**
 * Таблица commandId (design.md §1.9, task 3.4).
 * Встроенная карта RK-G200S заполнена из reverse-engineering протокола R4S
 * (ClusterM/skykettle-ha, KomX/ESPHome-Ready4Sky); пользователь может
 * переопределить любой commandId файлом SKYKETTLE_COMMAND_MAP_FILE.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FieldSpec } from '../protocol/fields.js';

export const COMMAND_KEYS = [
  'getVersion',
  'syncTime',
  'turnOn',
  'stop',
  'setMainMode',
  'startBoil',
  'setTemperature',
  'status',
  'setLight',
  'setSound',
] as const;

export type CommandKey = (typeof COMMAND_KEYS)[number];

export interface CommandDef {
  /** Имя BLE-команды из приложения (Start/Stop/GetFullProgram/...). */
  name: string;
  commandId: number | null;
  verified: boolean;
  payloadFields?: Record<string, FieldSpec>;
}

export interface CommandMap {
  model: string;
  verified: boolean;
  note?: string;
  commands: Record<CommandKey, CommandDef>;
}

export class UnverifiedCommandError extends Error {
  constructor(key: CommandKey, def: CommandDef | undefined) {
    super(
      `Команда «${def?.name ?? key}» ещё не верифицирована на RK-G200S (commandId неизвестен). ` +
        'Проведите верификацию (sniff GATT-обмена или skykettle_send_raw, task 3.4) и укажите ' +
        'commandId в файле SKYKETTLE_COMMAND_MAP_FILE.',
    );
    this.name = 'UnverifiedCommandError';
  }
}

function findPackageRoot(): string {
  // от src/domain или dist: поднимаемся до package.json с нашим именем
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    try {
      const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
      if (pkg.name === '@redmond-mcp/skykettle-mcp') return dir;
    } catch {
      /* идём выше */
    }
    dir = dirname(dir);
  }
  return process.cwd();
}

function parseCommandMap(raw: unknown, source: string): CommandMap {
  const obj = raw as Partial<CommandMap>;
  if (!obj || typeof obj !== 'object' || !obj.commands || typeof obj.commands !== 'object') {
    throw new Error(`Некорректная карта команд (${source}): отсутствует секция "commands"`);
  }
  for (const [key, def] of Object.entries(obj.commands)) {
    if (!(COMMAND_KEYS as readonly string[]).includes(key)) {
      throw new Error(`Некорректная карта команд (${source}): неизвестная команда "${key}"`);
    }
    const d = def as CommandDef;
    if (d.commandId !== null && !(Number.isInteger(d.commandId) && d.commandId >= 0 && d.commandId <= 255)) {
      throw new Error(`Некорректная карта команд (${source}): commandId команды "${key}" должен быть 0..255 или null`);
    }
  }
  return obj as CommandMap;
}

export function loadCommandMap(userFile?: string): CommandMap {
  const builtinPath = join(findPackageRoot(), 'command-map', 'rk-g200s.json');
  const map = parseCommandMap(JSON.parse(readFileSync(builtinPath, 'utf8')), builtinPath);
  if (userFile) {
    const path = resolve(userFile);
    const user = parseCommandMap(JSON.parse(readFileSync(path, 'utf8')), path);
    for (const [key, def] of Object.entries(user.commands)) {
      map.commands[key as CommandKey] = { ...map.commands[key as CommandKey], ...def };
    }
    map.verified = map.verified || user.verified;
  }
  return map;
}

/** Вернуть команду с ненулевым commandId, иначе — понятная ошибка. */
export function requireCommand(map: CommandMap, key: CommandKey): CommandDef & { commandId: number } {
  const def = map.commands[key];
  if (!def || def.commandId === null) {
    throw new UnverifiedCommandError(key, def);
  }
  return def as CommandDef & { commandId: number };
}
