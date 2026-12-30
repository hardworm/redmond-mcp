import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadCommandMap, requireCommand, UnverifiedCommandError } from '../src/domain/commandMap.js';
import { fieldSize } from '../src/protocol/fields.js';
import {
  KETTLE_STATE,
  mapStateToStatus,
  resolvePreset,
  statusText,
  TEMPERATURE_PRESETS,
  validateTemperature,
  DomainError,
} from '../src/domain/states.js';

describe('карта команд', () => {
  it('встроенная карта RK-G200S: id из RE R4S (task 3.4)', () => {
    const map = loadCommandMap();
    expect(map.model).toContain('RK-G200S');
    expect(map.verified).toBe(true);
    expect(requireCommand(map, 'status').commandId).toBe(6);
    expect(requireCommand(map, 'stop').commandId).toBe(4);
    expect(requireCommand(map, 'turnOn').commandId).toBe(3);
    expect(requireCommand(map, 'getVersion').commandId).toBe(1);
    expect(requireCommand(map, 'syncTime').commandId).toBe(110);
    expect(requireCommand(map, 'setMainMode').commandId).toBe(5);
    expect(requireCommand(map, 'setSound').commandId).toBe(60);
    expect(requireCommand(map, 'setLight').commandId).toBe(55);
  });

  it('схема GET_STATUS и SET_MAIN_MODE — по 16 байт (struct MODELS_4, skykettle-ha)', () => {
    const map = loadCommandMap();
    const size = (key: 'status' | 'setMainMode'): number =>
      Object.values(map.commands[key].payloadFields!).reduce((sum, f) => sum + fieldSize(f), 0);
    expect(size('status')).toBe(16);
    expect(size('setMainMode')).toBe(16); // кадр 0x05 = 20 байт = MTU(23)-3: одна запись
  });

  it('requireCommand бросает UnverifiedCommandError при commandId=null', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cmdmap-'));
    const file = join(dir, 'map.json');
    writeFileSync(file, JSON.stringify({ commands: { stop: { name: 'Stop', commandId: null, verified: false } } }));
    const map = loadCommandMap(file);
    expect(() => requireCommand(map, 'stop')).toThrow(UnverifiedCommandError);
    expect(() => requireCommand(map, 'stop')).toThrow('SKYKETTLE_COMMAND_MAP_FILE');
  });

  it('файл пользователя переопределяет commandId (SKYKETTLE_COMMAND_MAP_FILE)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cmdmap-'));
    const file = join(dir, 'map.json');
    writeFileSync(
      file,
      JSON.stringify({
        model: 'RK-G200S',
        verified: true,
        commands: { stop: { name: 'Stop', commandId: 7, verified: true } },
      }),
    );
    const map = loadCommandMap(file);
    expect(requireCommand(map, 'stop').commandId).toBe(7);
    // остальные команды — по-прежнему из встроенной карты
    expect(requireCommand(map, 'status').commandId).toBe(6);
  });

  it('валидация карты: вне диапазона 0..255 и неизвестные ключи', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cmdmap-'));
    const file = join(dir, 'bad.json');
    writeFileSync(file, JSON.stringify({ commands: { stop: { name: 'Stop', commandId: 999, verified: true } } }));
    expect(() => loadCommandMap(file)).toThrow('0..255');
    const file2 = join(dir, 'bad2.json');
    writeFileSync(file2, JSON.stringify({ commands: { launchRockets: { name: 'X', commandId: 1, verified: true } } }));
    expect(() => loadCommandMap(file2)).toThrow('неизвестная команда');
  });
});

describe('доменная модель', () => {
  it('маппинг состояний (design §1.8)', () => {
    expect(mapStateToStatus(KETTLE_STATE.STANDBY)).toBe('READY');
    expect(mapStateToStatus(KETTLE_STATE.PROGRAM_EXECUTING)).toBe('ON');
    expect(mapStateToStatus(KETTLE_STATE.EMPTY)).toBe('READY');
    expect(mapStateToStatus(KETTLE_STATE.NOT_BASE)).toBe('NOT_BASE');
    expect(mapStateToStatus(KETTLE_STATE.ERROR)).toBe('NOT_AVAILABLE');
    expect(mapStateToStatus(undefined)).toBe('NOT_AVAILABLE');
  });

  it('тексты статусов как в приложении', () => {
    expect(statusText('READY')).toBe('Готов к работе');
    expect(statusText('ON')).toBe('Нагревает');
    expect(statusText('NOT_BASE')).toBe('Снят с подставки');
    expect(statusText('NOT_AVAILABLE')).toBe('Недоступен');
  });

  it('пресеты 100/90/85/80/75/70/35', () => {
    expect(TEMPERATURE_PRESETS.map((p) => p.celsius)).toEqual([100, 90, 85, 80, 75, 70, 35]);
    expect(resolvePreset('green_tea')).toBe(80);
    expect(() => resolvePreset('coffee' as never)).toThrow('Неизвестный пресет');
  });

  it('валидация температуры 35..100 (spec: «Недопустимая температура»)', () => {
    expect(validateTemperature(80)).toBe(80);
    expect(validateTemperature(35)).toBe(35);
    expect(validateTemperature(100)).toBe(100);
    for (const bad of [34, 101, 0, -5, 80.5, Number.NaN]) {
      expect(() => validateTemperature(bad)).toThrow(DomainError);
    }
  });
});
