/**
 * MCP-слой: регистрация инструментов (design.md §2.6), фильтрация allow/deny,
 * READ_ONLY, отключение raw (tasks 5.1–5.2), формат ответов (5.4),
 * инструкции сервера (5.5).
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { SkykettleConfig } from '../config.js';
import type { Logger } from '../logger.js';
import { KettleService, type ServiceResult } from '../domain/kettleService.js';
import { PALETTES, TEMPERATURE_PRESETS, TEMPERATURE_MAX, TEMPERATURE_MIN, type PresetKey } from '../domain/states.js';
import { BleAdapterError } from '../ble/nobleAdapter.js';
import { TransactionError } from '../protocol/transaction.js';
import { DomainError } from '../domain/states.js';
import { UnverifiedCommandError } from '../domain/commandMap.js';

export interface ToolDef {
  name: string;
  description: string;
  /** Блокируется в READ_ONLY-режиме. */
  mutates: boolean;
  /** Доступен только при SKYKETTLE_MCP_ENABLE_RAW=true. */
  rawOnly: boolean;
  schema: Record<string, z.ZodTypeAny>;
  handler: (args: any) => Promise<ServiceResult>;
}

const celsiusSchema = z
  .number()
  .int()
  .min(TEMPERATURE_MIN)
  .max(TEMPERATURE_MAX)
  .describe(`Целевая температура в °C (${TEMPERATURE_MIN}–${TEMPERATURE_MAX})`);

const temperatureHuman = `Пресеты: ${TEMPERATURE_PRESETS.map((p) => `${p.celsius}°C — ${p.name}`).join('; ')}`;

export function buildToolDefs(service: KettleService): ToolDef[] {
  return [
    {
      name: 'skykettle_scan',
      description:
        'Найти чайники REDMOND SkyKettle в эфире Bluetooth LE (фильтр по сервису Nordic UART ' +
        'и подстроке имени из конфигурации). Возвращает список {mac, name, rssi}.',
      mutates: false,
      rawOnly: false,
      schema: {
        timeoutMs: z.number().int().min(1000).max(30000).optional().describe('Длительность сканирования, мс (по умолчанию из конфигурации)'),
      },
      handler: async (args) => {
        const devices = await service.scan(args.timeoutMs);
        return {
          data: { devices },
          human: devices.length
            ? `Найдено устройств: ${devices.length}\n${devices.map((d) => `- ${d.name || '(без имени)'} ${d.mac} (RSSI ${d.rssi})`).join('\n')}`
            : 'Чайники не найдены. Проверьте, что устройство включено и рядом.',
        };
      },
    },
    {
      name: 'skykettle_connect',
      description:
        'Подключиться к чайнику (по MAC или из конфигурации SKYKETTLE_MAC/SKYKETTLE_NAME): ' +
        'GATT-discovery, подписка на уведомления, аутентификация pairToken.',
      mutates: false,
      rawOnly: false,
      schema: {
        mac: z.string().regex(/^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/).optional().describe('MAC-адрес вида AA:BB:CC:DD:EE:FF; по умолчанию — из конфигурации'),
      },
      handler: async (args) => service.connect(args.mac),
    },
    {
      name: 'skykettle_disconnect',
      description: 'Отключиться от чайника.',
      mutates: false,
      rawOnly: false,
      schema: {},
      handler: () => service.disconnect(),
    },
    {
      name: 'skykettle_status',
      description:
        'Текущее состояние чайника: состояние (STANDBY/PROGRAM_EXECUTING/…), программа, ' +
        'целевая и фактическая температура, кипение, статус READY/ON/NOT_BASE/NOT_AVAILABLE.',
      mutates: false,
      rawOnly: false,
      schema: {},
      handler: () => service.status(),
    },
    {
      name: 'skykettle_start_boil',
      description:
        `Запустить кипячение (без параметров или temperature=100) либо нагрев до ${TEMPERATURE_MIN}–${TEMPERATURE_MAX} °C, ` +
        `preset — ключ чайного пресета. ${temperatureHuman}`,
      mutates: true,
      rawOnly: false,
      schema: {
        temperature: celsiusSchema.optional(),
        preset: z.enum(TEMPERATURE_PRESETS.map((p) => p.key) as [PresetKey, ...PresetKey[]]).optional().describe('Пресет: boil|black_tea|oolong|green_tea|yellow_tea|white_tea|baby_food'),
      },
      handler: (args) => service.startBoil({ celsius: args.temperature, preset: args.preset }),
    },
    {
      name: 'skykettle_stop',
      description: 'Остановить текущую программу чайника.',
      mutates: true,
      rawOnly: false,
      schema: {},
      handler: () => service.stop(),
    },
    {
      name: 'skykettle_set_temperature',
      description: `Установить целевую температуру подогрева (${TEMPERATURE_MIN}–${TEMPERATURE_MAX} °C). ${temperatureHuman}`,
      mutates: true,
      rawOnly: false,
      schema: { celsius: celsiusSchema },
      handler: (args) => service.setTemperature(args.celsius),
    },
    {
      name: 'skykettle_set_sound',
      description: 'Включить/выключить звуковое оповещение (зуммер).',
      mutates: true,
      rawOnly: false,
      schema: { enabled: z.boolean().describe('true — звук включён, false — выключен') },
      handler: (args) => service.setSound(args.enabled),
    },
    {
      name: 'skykettle_set_light',
      description: `Управление подсветкой: палитра (${Object.keys(PALETTES).join('|')}) и вкл/выкл.`,
      mutates: true,
      rawOnly: false,
      schema: {
        palette: z.enum(Object.keys(PALETTES) as [string, ...string[]]).optional().describe('BOIL_LIGHT | NIGHT_LIGHT | DISCO'),
        on: z.boolean().optional().describe('false — выключить подсветку'),
      },
      handler: (args) => service.setLight(args),
    },
    {
      name: 'skykettle_send_raw',
      description:
        'Отправить произвольный BLE-кадр (hex, кадр начинается с 55 и заканчивается AA) — ' +
        'для верификации commandId на устройстве. Включается SKYKETTLE_MCP_ENABLE_RAW=true.',
      mutates: true,
      rawOnly: true,
      schema: { hex: z.string().min(8).describe('hex-строка кадра, например 5500ff0011223344556677aa') },
      handler: (args) => service.sendRaw(args.hex),
    },
  ];
}

/** Фильтрация инструментов: allow/deny-паттерны, READ_ONLY, raw (spec: «Конфигурация и фильтры инструментов»). */
export function isVisible(def: ToolDef, config: SkykettleConfig): boolean {
  if (config.denyPattern?.test(def.name)) return false;
  if (config.allowPattern && !config.allowPattern.test(def.name)) return false;
  if (def.rawOnly && !config.enableRaw) return false;
  if (def.mutates && config.readOnly) return false;
  return true;
}

function errorToText(err: unknown): string {
  if (err instanceof BleAdapterError || err instanceof TransactionError || err instanceof DomainError || err instanceof UnverifiedCommandError) {
    return err.message;
  }
  if (err instanceof Error) return `Ошибка: ${err.message}`;
  return String(err);
}

const SERVER_INSTRUCTIONS =
  'Управление чайником REDMOND SkyKettle (BLE). Типовые сценарии: «завари чай» → ' +
  'skykettle_start_boil с preset; «поставь 80 градусов» → skykettle_set_temperature; ' +
  '«какая температура?» → skykettle_status. Если устройство не подключено, инструменты ' +
  'подключаются автоматически (нужны SKYKETTLE_MAC или SKYKETTLE_NAME в конфигурации); ' +
  'skykettle_scan помогает найти MAC. Ответы содержат JSON и человекочитаемое резюме.';

export interface BuiltServer {
  server: McpServer;
  tools: ToolDef[];
  visibleNames: string[];
}

export function buildServer(
  config: SkykettleConfig,
  service: KettleService,
  log: Logger,
): BuiltServer {
  const server = new McpServer(
    { name: 'skykettle-mcp', version: '0.1.0' },
    { instructions: SERVER_INSTRUCTIONS },
  );
  const tools = buildToolDefs(service);
  const visible = tools.filter((t) => isVisible(t, config));
  for (const def of visible) {
    server.registerTool(
      def.name,
      {
        description: def.description,
        inputSchema: def.schema,
        annotations: { readOnlyHint: !def.mutates, destructiveHint: false, openWorldHint: false },
      },
      async (args: any) => {
        log.debug(`tool ${def.name}`, JSON.stringify(args ?? {}));
        try {
          const result = await def.handler(args ?? {});
          return {
            content: [
              { type: 'text' as const, text: JSON.stringify(result.data, null, 2) },
              { type: 'text' as const, text: result.human },
            ],
          };
        } catch (err) {
          log.warn(`tool ${def.name} завершился ошибкой`, err);
          return {
            isError: true,
            content: [{ type: 'text' as const, text: errorToText(err) }],
          };
        }
      },
    );
  }
  return { server, tools, visibleNames: visible.map((t) => t.name) };
}
