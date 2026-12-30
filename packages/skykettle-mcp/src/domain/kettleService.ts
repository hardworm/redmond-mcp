/**
 * KettleService (design.md §2.3–2.4): машина состояний подключения, lazy connect,
 * реконнект с backoff, доменные команды, READ_ONLY, кэш статуса.
 *
 * Протокол подтверждён по reverse-engineering R4S (task 3.4):
 * github.com/ClusterM/skykettle-ha, github.com/KomX/ESPHome-Ready4Sky.
 * Ответ устройства — payload без заголовка [0x55, packageId, commandId];
 * ack-байт: 0x01 = OK (turnOn/turnOff/setMainMode/setSound), 0x00 = OK (setLight).
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { SkykettleConfig } from '../config.js';
import type { Logger } from '../logger.js';
import { NobleAdapter, type DiscoveredDevice } from '../ble/nobleAdapter.js';
import { TransactionError, TransactionManager } from '../protocol/transaction.js';
import { AUTH_COMMAND_ID, generatePairToken, isPairToken } from '../protocol/auth.js';
import { decodePayload, encodePayload } from '../protocol/fields.js';
import { loadCommandMap, requireCommand, type CommandDef, type CommandMap } from './commandMap.js';
import {
  modeName,
  PALETTES,
  PROGRAMS,
  resolvePreset,
  statusText,
  validateTemperature,
  TEMPERATURE_MAX,
  type KettleStatusCode,
  type PresetKey,
} from './states.js';

export type ConnectionState =
  | 'IDLE'
  | 'SCANNING'
  | 'CONNECTING'
  | 'DISCOVERING'
  | 'AUTHENTICATING'
  | 'READY'
  | 'DISCONNECTED';

/** Расшифрованный GET_STATUS (16-байтовая struct, MODELS_4). */
export interface KettleStatus {
  mode?: number;
  modeName?: string;
  targetTemp?: number;
  currentTemp?: number;
  isOn?: boolean;
  isBoiling?: boolean;
  soundEnabled?: boolean;
  parentalControl?: boolean;
  colorInterval?: number;
  errorCode?: number;
  boilTime?: number;
  /** Сырой байт 0x80+мин из статуса: round-trip в SET_MAIN_MODE без сброса. */
  boilTimeRaw?: number;
  status: KettleStatusCode;
  statusText: string;
  /** true, если payload распознан по схеме карты команд. */
  decoded: boolean;
  raw?: string;
}

export interface ServiceResult {
  data: unknown;
  human: string;
}

const RECONNECT_BACKOFF_MS = [1000, 2000, 4000];

interface StateFileContents {
  mac?: string;
  pairTokenHex?: string;
}

export class KettleService {
  readonly adapter: NobleAdapter;
  private readonly tx: TransactionManager;
  private readonly commandMap: CommandMap;
  private readonly log: Logger;
  private state: ConnectionState = 'IDLE';
  private pairToken: Buffer | undefined;
  private firmwareVersion: string | undefined;
  private cachedStatus: KettleStatus | null = null;
  private reconnecting: Promise<void> | null = null;
  private connectingPromise: Promise<void> | null = null;

  constructor(
    private readonly config: SkykettleConfig,
    log: Logger,
    adapter?: NobleAdapter,
    commandMap?: CommandMap,
  ) {
    this.log = log;
    this.adapter = adapter ?? new NobleAdapter(log, config.attMtu);
    this.commandMap = commandMap ?? loadCommandMap(config.commandMapFile);
    this.tx = new TransactionManager(this.adapter, {
      timeoutMs: config.timeoutMs,
      retries: 1,
      log,
    });
    this.pairToken = this.loadPersistedToken();
    this.adapter.setNotifyListener((data) => {
      this.tx.handleNotify(data);
      this.tryCacheStatus(data);
    });
    this.adapter.setDisconnectListener((mac) => {
      this.state = 'DISCONNECTED';
      this.tx.abort('Соединение с чайником разорвано');
      void this.tryReconnect(mac);
    });
  }

  get connectionState(): ConnectionState {
    return this.state;
  }

  // ── публичные операции ────────────────────────────────────────────────

  async scan(timeoutMs?: number): Promise<DiscoveredDevice[]> {
    const devices = await this.adapter.scan({
      timeoutMs: timeoutMs ?? this.config.scanTimeoutMs,
      nameFilter: this.config.name,
    });
    return devices;
  }

  /** Явное подключение; mac — явный MAC или из конфигурации/сохранённого состояния. */
  async connect(mac?: string): Promise<ServiceResult> {
    const target = mac ?? this.config.mac ?? this.loadStateFile().mac;
    if (!target) {
      const devices = await this.scan();
      const byName = this.config.name
        ? devices.filter((d) => d.name.toLowerCase().includes(this.config.name!.toLowerCase()))
        : devices;
      if (byName.length === 0) {
        throw new Error(
          'Не задан SKYKETTLE_MAC и в эфире не найдено устройство по SKYKETTLE_NAME — ' +
            `просканировано ${devices.length} устройств`,
        );
      }
      return this.connectTo(byName[0].mac);
    }
    return this.connectTo(target);
  }

  async disconnect(): Promise<ServiceResult> {
    await this.adapter.disconnect();
    this.state = 'IDLE';
    this.tx.abort('Отключено по команде');
    return { data: { connected: false }, human: 'Отключено от чайника' };
  }

  /** GET_STATUS (0x06): полный расшифрованный статус чайника. */
  async status(): Promise<ServiceResult> {
    await this.ensureReady();
    const def = requireCommand(this.commandMap, 'status');
    const response = await this.tx.send(def.commandId);
    const status = this.parseStatusResponse(response);
    this.cachedStatus = status;
    return { data: status, human: this.humanStatus(status) };
  }

  /**
   * Запуск: SET_MAIN_MODE (0x05) + TURN_ON (0x03).
   * Без температуры — чистое кипячение (mode=BOIL, target=0);
   * с температурой < 100 — режим нагревания (mode=HEAT, target=celsius).
   */
  async startBoil(args: { celsius?: number; preset?: PresetKey }): Promise<ServiceResult> {
    this.assertWritable();
    const celsius = args.preset !== undefined ? resolvePreset(args.preset) : args.celsius;
    if (celsius !== undefined) validateTemperature(celsius);
    return this.runMainMode(celsius);
  }

  /** Нагрев до целевой температуры (0 = кипятчение). */
  async setTemperature(celsius: number): Promise<ServiceResult> {
    this.assertWritable();
    validateTemperature(celsius);
    return this.runMainMode(celsius);
  }

  /** TURN_OFF (0x04). */
  async stop(): Promise<ServiceResult> {
    this.assertWritable();
    await this.ensureReady();
    const def = requireCommand(this.commandMap, 'stop');
    await this.sendAck(def, undefined, 1);
    return { data: { stopped: true }, human: 'Чайник выключен' };
  }

  /** SET_SOUND (0x3C). */
  async setSound(enabled: boolean): Promise<ServiceResult> {
    this.assertWritable();
    await this.ensureReady();
    const def = requireCommand(this.commandMap, 'setSound');
    await this.sendAck(def, encodePayload(def.payloadFields ?? {}, { enabled }), 1);
    return {
      data: { soundEnabled: enabled },
      human: `Звуковое оповещение ${enabled ? 'включено' : 'выключено'}`,
    };
  }

  /** SET_LIGHT_SWITCH (0x37): ack 0x00 = OK. */
  async setLight(args: { palette?: keyof typeof PALETTES; on?: boolean }): Promise<ServiceResult> {
    this.assertWritable();
    await this.ensureReady();
    const def = requireCommand(this.commandMap, 'setLight');
    const palette = args.palette ?? 'BOIL_LIGHT';
    const enabled = args.on !== false;
    const lightType = PALETTES[palette];
    await this.sendAck(
      def,
      encodePayload(def.payloadFields ?? {}, { lightType, lightType2: lightType, enabled }),
      0,
    );
    return {
      data: { palette, on: enabled },
      human: `Подсветка ${palette}${enabled ? ' включена' : ' выключена'}`,
    };
  }

  async sendRaw(hex: string): Promise<ServiceResult> {
    this.assertWritable();
    const cleaned = hex.trim().replace(/[\s,]/g, '');
    if (!/^([0-9a-fA-F]{2})+$/.test(cleaned)) {
      throw new Error('Ожидается hex-строка чётной длины без префикса 0x, например "5500ff0011223344556677aa"');
    }
    await this.ensureReady();
    const frame = Buffer.from(cleaned, 'hex');
    const limit = this.adapter.negotiatedMtu - 3;
    if (frame.length > limit) {
      throw new Error(
        `Кадр ${frame.length} байт превышает лимит одной BLE-записи (${limit} при MTU ` +
          `${this.adapter.negotiatedMtu}): R4S-мост игнорирует фрагментированные кадры ` +
          '(проверено на RK-G200S, task 3.4) — сократите payload',
      );
    }
    this.log.info(`send_raw: ${frame.toString('hex')}`);
    const response = await this.tx.sendRaw(frame);
    return {
      data: { request: frame.toString('hex'), response: response.toString('hex') },
      human: `Ответ устройства: ${response.toString('hex')}`,
    };
  }

  // ── внутренняя механика ───────────────────────────────────────────────

  /**
   * SET_MAIN_MODE + TURN_ON; celsius undefined/100 → режим кипячения.
   * Как skykettle-ha.update(): если чайник уже включён, смена режима требует
   * TURN_OFF → пауза → SET_MAIN_MODE → TURN_ON; boilTimeRaw берётся из
   * текущего статуса, чтобы не сбросить пользовательскую коррекцию.
   */
  private async runMainMode(celsius?: number): Promise<ServiceResult> {
    await this.ensureReady();
    const def = requireCommand(this.commandMap, 'setMainMode');
    const boil = celsius === undefined || celsius >= TEMPERATURE_MAX;
    const current = await this.status();
    const status = current.data as KettleStatus;
    if (status.isOn) {
      const offDef = requireCommand(this.commandMap, 'stop');
      await this.sendAck(offDef, undefined, 1);
      await new Promise((r) => setTimeout(r, 200));
    }
    const payload = encodePayload(def.payloadFields ?? {}, {
      mode: boil ? PROGRAMS.BOIL : PROGRAMS.HEAT,
      temperature: boil ? 0 : celsius,
      boilTimeRaw: status.boilTimeRaw ?? 0x80,
    });
    await this.sendAck(def, payload, 1);
    const onDef = requireCommand(this.commandMap, 'turnOn');
    await this.sendAck(onDef, undefined, 1);
    this.cachedStatus = null;
    if (boil) {
      return { data: { started: true, mode: 'boil' }, human: 'Кипячение запущено' };
    }
    return {
      data: { started: true, mode: 'heat', celsius },
      human: `Нагрев до ${celsius} °C запущен`,
    };
  }

  /** Отправка с проверкой ack-байта ответа. */
  private async sendAck(
    def: CommandDef & { commandId: number },
    payload: Buffer | undefined,
    okByte: number,
  ): Promise<void> {
    const response = await this.tx.send(def.commandId, payload);
    const data = response.subarray(3, -1);
    if (data.length === 0 || data[0] !== okByte) {
      throw new TransactionError(
        `Чайник не принял команду «${def.name}» (ответ: ${response.toString('hex')})`,
        'write',
      );
    }
  }

  /** Lazy connect (task 5.3): первое обращение к устройству подключает его. */
  private async ensureReady(): Promise<void> {
    if (this.state === 'READY' && this.adapter.is_connected) return;
    if (this.connectingPromise) return this.connectingPromise;
    const target = this.config.mac ?? this.adapter.mac ?? this.loadStateFile().mac;
    if (!target) {
      throw new Error(
        'Устройство не подключено: укажите MAC в skykettle_connect либо задайте ' +
          'SKYKETTLE_MAC/SKYKETTLE_NAME для автоматического подключения',
      );
    }
    this.connectingPromise = this.connectTo(target).then(() => undefined);
    try {
      await this.connectingPromise;
    } finally {
      this.connectingPromise = null;
    }
  }

  private async connectTo(mac: string): Promise<ServiceResult> {
    this.state = 'CONNECTING';
    try {
      await this.adapter.connect(mac);
      this.state = 'AUTHENTICATING';
      await this.authenticate();
      this.firmwareVersion = await this.readVersion();
      await this.syncTime();
      this.state = 'READY';
      this.savePairToken(mac);
      return {
        data: {
          connected: true,
          mac,
          mtu: this.adapter.negotiatedMtu,
          firmware: this.firmwareVersion ?? 'неизвестна',
        },
        human:
          `Подключено к чайнику ${mac} (MTU ${this.adapter.negotiatedMtu}` +
          `${this.firmwareVersion ? `, прошивка ${this.firmwareVersion}` : ''})`,
      };
    } catch (err) {
      this.state = 'DISCONNECTED';
      await this.adapter.disconnect().catch(() => undefined);
      throw err;
    }
  }

  /**
   * Auth: commandId 0xFF + 8-байтовый pairToken (design.md §1.7).
   * Ответ 0x00 = «ключ не связан»: чайник входит в режим сопряжения, когда
   * удерживается «+» (r4s-bluetooth). Повторяем попытки, чтобы пользователь
   * успел удержать кнопку; после успеха ключ запоминается чайником.
   */
  private async authenticate(): Promise<void> {
    const token = this.resolvePairToken();
    const attempts = 4;
    let lastResponse: Buffer | undefined;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const response = await this.tx.send(AUTH_COMMAND_ID, token);
      lastResponse = response;
      const payload = response.subarray(3, -1);
      if (payload.length >= 1 && payload[0] !== 0) return;
      if (attempt < attempts) {
        this.log.info(
          `Auth: чайник отклонил ключ (попытка ${attempt}/${attempts}) — удерживайте «+» на чайнике`,
        );
        await new Promise((r) => setTimeout(r, 1200));
      }
    }
    throw new TransactionError(
      `Чайник отклонил аутентификацию (ответ: ${lastResponse?.toString('hex') ?? 'нет'}) ` +
        '— вероятно, он уже связан другим ключом (приложение REDMOND на телефоне). ' +
        'Зажмите и держите «+» на чайнике и повторите skykettle_connect в течение ' +
        'нескольких секунд; либо задайте прежний SKYKETTLE_MCP_PAIR_TOKEN. ' +
        'Внимание: после привязки нового ключа приложение на телефоне придётся ' +
        'пере-спарить.',
      'write',
    );
  }

  /** GET_VERSION (0x01): handshake прошивки, нелогален при ошибке. */
  private async readVersion(): Promise<string | undefined> {
    const def = this.commandMap.commands.getVersion;
    if (!def || def.commandId === null) return undefined;
    try {
      const response = await this.tx.send(def.commandId);
      const payload = response.subarray(3, -1);
      if (payload.length < 2) return undefined;
      return `${payload[0]}.${payload[1]}`;
    } catch (err) {
      this.log.warn('Не удалось прочитать версию прошивки', err);
      return undefined;
    }
  }

  /**
   * SYNC_TIME (0x6E): как в skykettle-ha — сразу после успешного Auth
   * (kettle_connection._connect_if_need). Payload '<ii': unix-время и
   * tz-смещение (секунды, восток — положительное), ack 0x00 = OK.
   * Нелогален: старые прошивки могут не поддерживать.
   */
  private async syncTime(): Promise<void> {
    const def = this.commandMap.commands.syncTime;
    if (!def || def.commandId === null) return;
    try {
      const payload = Buffer.alloc(8);
      payload.writeInt32LE(Math.floor(Date.now() / 1000), 0);
      payload.writeInt32LE(-new Date().getTimezoneOffset() * 60, 4);
      await this.sendAck({ ...def, commandId: def.commandId }, payload, 0);
    } catch (err) {
      this.log.debug('SYNC_TIME не применён (не критично)', err);
    }
  }

  private resolvePairToken(): Buffer {
    if (this.config.pairToken && isPairToken(this.config.pairToken)) return this.config.pairToken;
    if (this.pairToken && isPairToken(this.pairToken)) return this.pairToken;
    this.pairToken = generatePairToken();
    return this.pairToken;
  }

  /** Парсинг 16-байтового ответа GET_STATUS по схеме карты команд. */
  private parseStatusResponse(response: Buffer): KettleStatus {
    const payload = response.subarray(3, -1);
    const base: KettleStatus = {
      status: 'NOT_AVAILABLE',
      statusText: statusText('NOT_AVAILABLE'),
      decoded: false,
      raw: response.toString('hex'),
    };
    const def = this.commandMap.commands.status;
    if (!def.payloadFields) return base;
    try {
      const fields = decodePayload(payload, def.payloadFields);
      const num = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined);
      const mode = num(fields.mode);
      const errorCode = num(fields.errorCode);
      const currentTemp = num(fields.currentTemp);
      const isOn = fields.isOn === true;
      const targetRaw = num(fields.targetTemp);
      const targetTemp = targetRaw === 0 && isOn && mode === PROGRAMS.BOIL ? TEMPERATURE_MAX : targetRaw;
      let status: KettleStatusCode;
      if (errorCode !== undefined && errorCode !== 0) {
        status = 'NOT_AVAILABLE';
      } else if (isOn) {
        status = 'ON';
      } else {
        status = 'READY';
      }
      return {
        mode,
        modeName: modeName(mode),
        targetTemp,
        currentTemp,
        isOn,
        isBoiling: isOn && (mode === PROGRAMS.BOIL || mode === PROGRAMS.BOIL_AND_HEAT),
        soundEnabled: fields.soundEnabled === true,
        parentalControl: fields.parentalControl === true,
        colorInterval: num(fields.colorInterval),
        errorCode,
        boilTime:
          num(fields.boilTimeRaw) !== undefined && (num(fields.boilTimeRaw) as number) >= 0x80
            ? (num(fields.boilTimeRaw) as number) - 0x80
            : undefined,
        boilTimeRaw: num(fields.boilTimeRaw),
        status,
        statusText: statusText(status),
        decoded: true,
        raw: response.toString('hex'),
      };
    } catch (err) {
      this.log.debug('Не удалось декодировать статус по схеме', err);
      return base;
    }
  }

  /** Попытка обновить кэш из спонтанного уведомления со статусом. */
  private tryCacheStatus(data: Buffer): void {
    const statusDef = this.commandMap.commands.status;
    if (statusDef.commandId === null || !statusDef.payloadFields) return;
    if (data.length < 5 || data[0] !== 0x55 || data[2] !== statusDef.commandId) return;
    try {
      const parsed = this.parseStatusResponse(data);
      if (parsed.decoded) {
        this.cachedStatus = parsed;
        this.log.debug('Кэш статуса обновлён из уведомления');
      }
    } catch {
      /* не наш формат — игнорируем */
    }
  }

  private async tryReconnect(mac: string): Promise<void> {
    if (this.reconnecting) return this.reconnecting;
    this.reconnecting = (async () => {
      for (let attempt = 0; attempt < RECONNECT_BACKOFF_MS.length; attempt++) {
        const delay = RECONNECT_BACKOFF_MS[attempt];
        this.log.info(`Переподключение к ${mac}: попытка ${attempt + 1}/${RECONNECT_BACKOFF_MS.length} через ${delay} мс`);
        await new Promise((r) => setTimeout(r, delay));
        try {
          await this.connectTo(mac);
          this.log.info(`Переподключено к ${mac}`);
          return;
        } catch (err) {
          this.log.warn(`Попытка ${attempt + 1} не удалась`, err);
        }
      }
      this.state = 'DISCONNECTED';
      this.log.error(`Не удалось переподключиться к ${mac} за ${RECONNECT_BACKOFF_MS.length} попытки`);
    })().finally(() => {
      this.reconnecting = null;
    });
    return this.reconnecting;
  }

  private assertWritable(): void {
    if (this.config.readOnly) {
      throw new Error(
        'Сервер запущен в режиме READ_ONLY (SKYKETTLE_MCP_READ_ONLY=true) — ' +
          'мутирующие команды запрещены',
      );
    }
  }

  private humanStatus(s: KettleStatus): string {
    const parts = [`Статус: ${s.statusText} (${s.status})`];
    if (s.decoded) {
      if (s.modeName) parts.push(`режим: ${s.modeName}`);
      if (s.currentTemp !== undefined) parts.push(`фактическая ${s.currentTemp} °C`);
      if (s.isOn && s.targetTemp) parts.push(`целевая ${s.targetTemp} °C`);
      if (s.isBoiling) parts.push('кипятится');
      if (s.errorCode) parts.push(`код ошибки ${s.errorCode}`);
    } else {
      parts.push('raw-ответ (раскодирование по схеме недоступно)');
    }
    return parts.join(', ');
  }

  // ── state-файл (pairToken, MAC) ───────────────────────────────────────

  private loadStateFile(): StateFileContents {
    try {
      if (existsSync(this.config.stateFile)) {
        return JSON.parse(readFileSync(this.config.stateFile, 'utf8')) as StateFileContents;
      }
    } catch (err) {
      this.log.warn('Не удалось прочитать state-файл', err);
    }
    return {};
  }

  private loadPersistedToken(): Buffer | undefined {
    const hex = this.loadStateFile().pairTokenHex;
    if (hex && /^[0-9a-f]{16}$/.test(hex)) {
      this.log.debug('Загружен сохранённый pairToken из state-файла');
      return Buffer.from(hex, 'hex');
    }
    return undefined;
  }

  private savePairToken(mac: string): void {
    const token = this.pairToken ?? randomBytes(0);
    try {
      mkdirSync(dirname(this.config.stateFile), { recursive: true });
      writeFileSync(
        this.config.stateFile,
        JSON.stringify({ mac, pairTokenHex: token.toString('hex') }, null, 2),
        { mode: 0o600 },
      );
    } catch (err) {
      this.log.warn('Не удалось сохранить state-файл', err);
    }
  }
}
