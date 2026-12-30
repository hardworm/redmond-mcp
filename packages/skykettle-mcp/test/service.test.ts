import { describe, expect, it, vi } from 'vitest';
import type { NobleAdapter } from '../src/ble/nobleAdapter.js';
import { KettleService, type KettleStatus } from '../src/domain/kettleService.js';
import type { SkykettleConfig } from '../src/config.js';
import { createLogger } from '../src/logger.js';
import { loadCommandMap } from '../src/domain/commandMap.js';
import { DomainError } from '../src/domain/states.js';

/**
 * BLE-заглушка по протоколу R4S (task 3.4): ответ = [0x55, id, cmd, ...payload, 0xAA],
 * без ack-заголовка. Default payload: Auth → [1], GET_VERSION → [2,0], ack → [1].
 */
class MockDevice {
  connectCount = 0;
  writtenFrames: Buffer[] = [];
  connectShouldFail = false;
  /** Полный ответный payload по commandId (перекрывает default). */
  payloadByCommand = new Map<number, number[]>();
  /** false — устройство «молчит» (нет ответа). */
  respond = true;
  failAuth = false;

  private notifyCb: ((d: Buffer) => void) | null = null;
  private disconnectCb: ((mac: string) => void) | null = null;

  setNotifyListener(cb: (d: Buffer) => void): void {
    this.notifyCb = cb;
  }
  setDisconnectListener(cb: (mac: string) => void): void {
    this.disconnectCb = cb;
  }
  get is_connected(): boolean {
    return this._connected && !this.connectShouldFail;
  }
  private _connected = false;
  get negotiatedMtu(): number {
    return 23;
  }
  async connect(): Promise<void> {
    this.connectCount++;
    if (this.connectShouldFail) throw new Error('connect failed');
    this._connected = true;
  }
  async disconnect(): Promise<void> {
    this._connected = false;
  }
  async scan(): Promise<never[]> {
    return [];
  }
  simulateDisconnect(): void {
    this._connected = false;
    this.disconnectCb?.('AA:BB:CC:DD:EE:FF');
  }
  async write(frame: Buffer): Promise<void> {
    this.writtenFrames.push(Buffer.from(frame));
    if (!this.respond) return;
    const cmd = frame[2];
    let payload: number[];
    if (this.payloadByCommand.has(cmd)) {
      payload = this.payloadByCommand.get(cmd)!;
    } else if (cmd === 0xff) {
      payload = this.failAuth ? [0] : [1];
    } else if (cmd === 0x01) {
      payload = [2, 0]; // версия прошивки 2.0
    } else {
      payload = [1]; // ack OK
    }
    const response = Buffer.from([0x55, frame[1], cmd, ...payload, 0xaa]);
    queueMicrotask(() => this.notifyCb?.(response));
  }
}

const baseConfig = (overrides: Partial<SkykettleConfig> = {}): SkykettleConfig => ({
  mac: 'AA:BB:CC:DD:EE:FF',
  readOnly: false,
  timeoutMs: 300,
  enableRaw: false,
  logLevel: 'error',
  attMtu: 23,
  stateFile: '/tmp/skykettle-test-state.json',
  scanTimeoutMs: 1000,
  ...overrides,
});

const silentLog = createLogger('error', { write: () => true } as never);

const service = (device: MockDevice, config = baseConfig()): KettleService =>
  new KettleService(config, silentLog, device as unknown as NobleAdapter, loadCommandMap());

/** Собрать 16-байтовый payload GET_STATUS по struct MODELS_4. */
const statusPayload = (f: {
  mode?: number;
  targetTemp?: number;
  soundEnabled?: boolean;
  currentTemp?: number;
  isOn?: boolean;
  errorCode?: number;
  boilTimeRaw?: number;
}): number[] => [
  f.mode ?? 0,
  0,
  f.targetTemp ?? 0,
  0,
  f.soundEnabled ? 1 : 0,
  f.currentTemp ?? 20,
  0,
  0,
  f.isOn ? 1 : 0,
  f.errorCode ?? 0,
  0,
  0,
  0,
  f.boilTimeRaw ?? 0x80,
  0,
  0,
];

describe('KettleService (протокол R4S, task 3.4)', () => {
  it('lazy connect: Auth (0xFF) → GET_VERSION (0x01) → команда', async () => {
    const device = new MockDevice();
    const svc = service(device);
    await svc.stop();
    expect(device.connectCount).toBe(1);
    expect(svc.connectionState).toBe('READY');
    const cmds = device.writtenFrames.map((f) => f[2]);
    expect(cmds).toEqual([0xff, 0x01, 0x6e, 0x04]); // auth, version, sync_time, turn_off
    // Auth-кадр: 0x55, id, 0xFF, 8-байтовый token, 0xAA
    const auth = device.writtenFrames[0];
    expect(auth).toHaveLength(12);
  });

  it('skykettle_connect возвращает версию прошивки из GET_VERSION', async () => {
    const device = new MockDevice();
    const svc = service(device);
    const result = await svc.connect('AA:BB:CC:DD:EE:FF');
    expect(result.human).toContain('2.0');
    expect((result.data as { firmware: string }).firmware).toBe('2.0');
  });

  it('ack ≠ 1 отклоняется с hex-ответом (напр. чайник снят с подставки)', async () => {
    const device = new MockDevice();
    device.payloadByCommand.set(0x04, [0]);
    const svc = service(device);
    await expect(svc.stop()).rejects.toThrow(/не принял команду «TURN_OFF»/);
  });

  it('startBoil с пресетом green_tea → SET_MAIN_MODE(HEAT, 80) + TURN_ON', async () => {
    const device = new MockDevice();
    const svc = service(device);
    const result = await svc.startBoil({ preset: 'green_tea' });
    const mode = device.writtenFrames.find((f) => f[2] === 0x05)!;
    const payload = [...mode.subarray(3, -1)];
    expect(payload).toHaveLength(16);
    expect(payload[0]).toBe(1); // HEAT
    expect(payload[2]).toBe(80);
    expect(payload[13]).toBe(0x80); // boilTimeRaw = 0x80 + 0 (struct 'BxBxxxxxxxxxxBxx')
    expect(device.writtenFrames.some((f) => f[2] === 0x03)).toBe(true); // TURN_ON
    expect(result.human).toContain('80');
  });

  it('startBoil() без параметров → чистое кипячение (mode=BOIL, target=0)', async () => {
    const device = new MockDevice();
    const svc = service(device);
    const result = await svc.startBoil({});
    const mode = device.writtenFrames.find((f) => f[2] === 0x05)!;
    expect([...mode.subarray(3, -1)]).toEqual([0, 0, 0, ...Array(10).fill(0), 0x80, 0, 0]);
    expect(result.human).toContain('Кипячение');
  });

  it('setTemperature(60) → SET_MAIN_MODE(HEAT, 60) + TURN_ON, без повторного connect', async () => {
    const device = new MockDevice();
    const svc = service(device);
    await svc.setTemperature(60);
    const mode = device.writtenFrames.find((f) => f[2] === 0x05)!;
    expect(mode[3]).toBe(1);
    expect(mode[5]).toBe(60); // index 5 = payload[2]
    expect(device.connectCount).toBe(1);
  });

  it('смена режима на лету (skykettle-ha): TURN_OFF → SET_MAIN_MODE → TURN_ON', async () => {
    const device = new MockDevice();
    // чайник включён (нагрев), коррекция времени кипячения -5 мин (raw 0x7b)
    device.payloadByCommand.set(0x06, statusPayload({ mode: 1, targetTemp: 95, currentTemp: 60, isOn: true, boilTimeRaw: 0x7b }));
    const svc = service(device);
    await svc.startBoil({});
    const cmds = device.writtenFrames.map((f) => f[2]);
    const iOff = cmds.indexOf(0x04);
    const iMode = cmds.indexOf(0x05);
    const iOn = cmds.lastIndexOf(0x03);
    expect(iOff).toBeGreaterThan(-1);
    expect(iMode).toBeGreaterThan(iOff); // сначала выключили
    expect(iOn).toBeGreaterThan(iMode); // потом включили
    const mode = device.writtenFrames.find((f) => f[2] === 0x05)!;
    expect(mode[3 + 13]).toBe(0x7b); // boilTimeRaw сохранён из статуса, не сброшен в 0x80
  });

  it('SYNC_TIME (0x6E) отправляется с int32 LE временем и tz-смещением', async () => {
    const device = new MockDevice();
    device.payloadByCommand.set(0x6e, [0]); // ack 0x00 = OK
    const svc = service(device);
    await svc.stop();
    const sync = device.writtenFrames.find((f) => f[2] === 0x6e)!;
    expect(sync.subarray(3, -1)).toHaveLength(8);
    const now = sync.subarray(3, 7).readInt32LE();
    expect(Math.abs(now - Math.floor(Date.now() / 1000))).toBeLessThan(5);
  });

  it('статус ON: isOn=1, mode=HEAT → нагрев 64→80 (spec: «Нагревает»)', async () => {
    const device = new MockDevice();
    device.payloadByCommand.set(0x06, statusPayload({ mode: 1, targetTemp: 80, currentTemp: 64, isOn: true }));
    const svc = service(device);
    const result = (await svc.status()) as { data: KettleStatus; human: string };
    expect(result.data.decoded).toBe(true);
    expect(result.data.status).toBe('ON');
    expect(result.data.currentTemp).toBe(64);
    expect(result.data.targetTemp).toBe(80);
    expect(result.data.isBoiling).toBe(false);
    expect(result.human).toContain('64 °C');
    expect(result.human).toContain('нагрев');
  });

  it('статус кипячения: mode=BOIL + isOn → isBoiling, целевая 100', async () => {
    const device = new MockDevice();
    device.payloadByCommand.set(0x06, statusPayload({ mode: 0, currentTemp: 64, isOn: true }));
    const svc = service(device);
    const result = (await svc.status()) as { data: KettleStatus; human: string };
    expect(result.data.isBoiling).toBe(true);
    expect(result.data.targetTemp).toBe(100);
    expect(result.human).toContain('кипятится');
  });

  it('статус READY: isOn=0', async () => {
    const device = new MockDevice();
    device.payloadByCommand.set(0x06, statusPayload({ isOn: false, currentTemp: 21 }));
    const svc = service(device);
    const result = (await svc.status()) as { data: KettleStatus };
    expect(result.data.status).toBe('READY');
  });

  it('код ошибки → NOT_AVAILABLE с кодом в тексте', async () => {
    const device = new MockDevice();
    device.payloadByCommand.set(0x06, statusPayload({ isOn: true, errorCode: 2 }));
    const svc = service(device);
    const result = (await svc.status()) as { data: KettleStatus; human: string };
    expect(result.data.status).toBe('NOT_AVAILABLE');
    expect(result.human).toContain('ошибки 2');
  });

  it('недопустимая температура отклоняется до обращения к устройству', async () => {
    const device = new MockDevice();
    const svc = service(device);
    await expect(svc.setTemperature(120)).rejects.toThrow(DomainError);
    expect(device.connectCount).toBe(0);
  });

  it('READ_ONLY блокирует мутирующие команды (task 4.4)', async () => {
    const device = new MockDevice();
    const svc = service(device, baseConfig({ readOnly: true }));
    await expect(svc.setSound(false)).rejects.toThrow(/READ_ONLY/);
    expect(device.connectCount).toBe(0);
  });

  it('отклонение Auth устройством даёт понятную ошибку', async () => {
    const device = new MockDevice();
    device.failAuth = true;
    const svc = service(device);
    await expect(svc.status()).rejects.toThrow(/отклонил аутентификацию/);
  });

  it('send_raw включает ответ устройства и требует валидного hex', async () => {
    const device = new MockDevice();
    const svc = service(device, baseConfig({ enableRaw: true }));
    await expect(svc.sendRaw('zzzz')).rejects.toThrow('hex');
    const result = await svc.sendRaw('5500ff0011223344556677aa');
    expect(result.human).toContain('Ответ устройства');
    const sent = device.writtenFrames.at(-1)!;
    expect(sent.toString('hex')).toBe('5500ff0011223344556677aa');
  });

  it('send_raw отклоняет кадр длиннее MTU−3 без отправки (R4S игнорирует фрагменты)', async () => {
    const device = new MockDevice();
    const svc = service(device);
    await svc.status(); // сначала lazy connect (auth/version/sync)
    const before = device.writtenFrames.length;
    await expect(svc.sendRaw('550105' + '00'.repeat(18) + 'aa')).rejects.toThrow(/превышает лимит одной BLE-записи/);
    expect(device.writtenFrames.length).toBe(before); // запись не выполнена
  });

  it('обрыв связи: авто-reconnect (3 попытки, backoff) возвращает READY', async () => {
    vi.useRealTimers();
    const device = new MockDevice();
    const svc = service(device);
    await svc.stop();
    expect(svc.connectionState).toBe('READY');
    device.simulateDisconnect();
    await vi.waitFor(() => expect(svc.connectionState).toBe('READY'), { timeout: 3000 });
    expect(device.connectCount).toBeGreaterThanOrEqual(2);
  });

  it('set_sound и set_light кодируют payload по схеме (light: ack 0 = OK)', async () => {
    const device = new MockDevice();
    device.payloadByCommand.set(0x37, [0]); // SET_LIGHT_SWITCH: 0 = OK
    const svc = service(device);
    await svc.setSound(false);
    const sound = device.writtenFrames.find((f) => f[2] === 0x3c)!;
    expect([...sound.subarray(3, -1)]).toEqual([0]);
    await svc.setLight({ palette: 'NIGHT_LIGHT', on: true });
    const light = device.writtenFrames.find((f) => f[2] === 0x37)!;
    expect([...light.subarray(3, -1)]).toEqual([1, 1, 1]);
  });
});
