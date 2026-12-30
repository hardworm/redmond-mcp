/**
 * Доменная модель чайника (design.md §1.8, модуль 5887 приложения — подтверждено).
 */

export const KETTLE_STATE = {
  STANDBY: 0,
  FIRMWARE_UPDATE: 1,
  PROGRAM_EXECUTING: 2,
  EMPTY: 3,
  NOT_BASE: 4,
  PAIRING: 5,
  USER_CONTROL: 6,
  ERROR: 255,
} as const;
export type KettleStateName = keyof typeof KETTLE_STATE;

export const PROGRAMS = {
  BOIL: 0,
  HEAT: 1,
  BOIL_AND_HEAT: 2,
  LIGHT: 3,
  DISCO: 4,
} as const;

/** Режимы SET_MAIN_MODE (MODE_NAMES из skykettle-ha). */
export const MODE_NAMES: Record<number, string> = {
  0: 'кипячение',
  1: 'нагрев',
  2: 'кипячение + нагрев',
  3: 'подсветка',
  4: 'светомузыка',
};

export function modeName(mode: number | undefined): string | undefined {
  return mode === undefined ? undefined : (MODE_NAMES[mode] ?? `неизвестный(${mode})`);
}

export const PALETTES = {
  BOIL_LIGHT: 0,
  NIGHT_LIGHT: 1,
  DISCO: 200,
} as const;

export type KettleStatusCode = 'READY' | 'ON' | 'NOT_BASE' | 'NOT_AVAILABLE';

/** Маппинг состояний устройства в человекочитаемый статус (модуль 5632). */
export function mapStateToStatus(state: number | undefined): KettleStatusCode {
  switch (state) {
    case KETTLE_STATE.STANDBY:
      return 'READY';
    case KETTLE_STATE.PROGRAM_EXECUTING:
      return 'ON';
    case KETTLE_STATE.EMPTY:
      return 'READY';
    case KETTLE_STATE.NOT_BASE:
      return 'NOT_BASE';
    default:
      return 'NOT_AVAILABLE';
  }
}

const STATUS_TEXT: Record<KettleStatusCode, string> = {
  READY: 'Готов к работе',
  ON: 'Нагревает',
  NOT_BASE: 'Снят с подставки',
  NOT_AVAILABLE: 'Недоступен',
};

export function statusText(status: KettleStatusCode): string {
  return STATUS_TEXT[status];
}

export function stateName(state: number | undefined): string {
  const found = (Object.entries(KETTLE_STATE) as [string, number][]).find(
    ([, v]) => v === state,
  );
  return found ? found[0] : `UNKNOWN(${state})`;
}

/** Пресеты температуры из приложения (mockKettlePresets, bundle.js:1693743). */
export const TEMPERATURE_PRESETS = [
  { key: 'boil', celsius: 100, name: 'Кипячение' },
  { key: 'black_tea', celsius: 90, name: 'Чёрный чай' },
  { key: 'oolong', celsius: 85, name: 'Чай улун' },
  { key: 'green_tea', celsius: 80, name: 'Зелёный чай' },
  { key: 'yellow_tea', celsius: 75, name: 'Жёлтый чай' },
  { key: 'white_tea', celsius: 70, name: 'Белый чай' },
  { key: 'baby_food', celsius: 35, name: 'Детское питание' },
] as const;
export type PresetKey = (typeof TEMPERATURE_PRESETS)[number]['key'];

export const TEMPERATURE_MIN = 35;
export const TEMPERATURE_MAX = 100;

export class DomainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DomainError';
  }
}

export function validateTemperature(celsius: number): number {
  if (!Number.isInteger(celsius) || celsius < TEMPERATURE_MIN || celsius > TEMPERATURE_MAX) {
    throw new DomainError(
      `Температура должна быть целой и находиться в диапазоне ${TEMPERATURE_MIN}–${TEMPERATURE_MAX} °C, получено: ${celsius}`,
    );
  }
  return celsius;
}

export function resolvePreset(preset: PresetKey): number {
  const found = TEMPERATURE_PRESETS.find((p) => p.key === preset);
  if (!found) {
    throw new DomainError(`Неизвестный пресет "${preset}". Доступны: ${TEMPERATURE_PRESETS.map((p) => p.key).join(', ')}`);
  }
  return found.celsius;
}
