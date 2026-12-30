/**
 * BLE-транспорт на @stoprocent/noble поверх BlueZ D-Bus (design.md §2.2–2.3, tasks 3.1–3.3).
 * Noble подключается лениво: отсутствие BlueZ/адаптера даёт понятную ошибку
 * в ответе инструмента, а не падение процесса MCP.
 */
import { chunkFrame } from './chunking.js';
import type { Transport } from '../protocol/transaction.js';
import type { Logger } from '../logger.js';

export const NUS_SERVICE_UUID = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
export const UART_RX_CHARACTERISTIC_UUID = '6e400002-b5a3-f393-e0a9-e50e24dcca9e';
export const UART_TX_CHARACTERISTIC_UUID = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';

/**
 * D-Bus-бэкенд noble отдаёт 128-битные UUID без дефисов (и в верхнем регистре),
 * поэтому сравнение UUID нормализуем.
 */
export function uuidEq(a: unknown, b: string): boolean {
  const norm = (v: string) => v.toLowerCase().replace(/-/g, '');
  return typeof a === 'string' && norm(a) === norm(b);
}

const BLUEZ_HINTS =
  'Проверьте Bluetooth: `systemctl status bluetooth`, `bluetoothctl show`; ' +
  'при отсутствии стека — `sudo apt install bluez bluetooth && sudo systemctl enable --now bluetooth`';

export interface DiscoveredDevice {
  mac: string;
  name: string;
  rssi: number;
}

export interface ScanOptions {
  timeoutMs: number;
  /** Подстрока имени (без учёта регистра), если задана. */
  nameFilter?: string;
}

export type DisconnectListener = (mac: string) => void;
export type NotifyListener = (data: Buffer) => void;

export class BleAdapterError extends Error {
  constructor(
    message: string,
    readonly kind: 'stack' | 'not-found' | 'nus' | 'io' | 'disconnected',
  ) {
    super(message);
    this.name = 'BleAdapterError';
  }
}

export class NobleAdapter implements Transport {
  private noble: any = null;
  private peripheral: any = null;
  private rx: any = null;
  private tx: any = null;
  private notifyCb: NotifyListener | null = null;
  private disconnectCb: DisconnectListener | null = null;
  private connectedMac: string | null = null;
  private mtu: number;

  constructor(
    private readonly log: Logger,
    private readonly configuredMtu = 23,
  ) {
    this.mtu = configuredMtu;
  }

  get is_connected(): boolean {
    return this.peripheral?.state === 'connected';
  }

  get mac(): string | null {
    return this.connectedMac;
  }

  get negotiatedMtu(): number {
    return this.mtu;
  }

  setNotifyListener(cb: NotifyListener | null): void {
    this.notifyCb = cb;
  }

  setDisconnectListener(cb: DisconnectListener | null): void {
    this.disconnectCb = cb;
  }

  /** Инициализировать noble и дождаться poweredOn (BlueZ доступен, адаптер включён). */
  async ensureStack(timeoutMs = 5000): Promise<void> {
    if (!this.noble) {
      // На Linux используем backend BlueZ D-Bus (не требует CAP_NET_RAW/setcap, в отличие
      // от hci-socket). Можно переопределить SKYKETTLE_MCP_NOBLE_BINDINGS=hci.
      process.env.NOBLE_BINDINGS ??= 'dbus';
      let nobleModule: any;
      try {
        nobleModule = await import('@stoprocent/noble');
      } catch (err) {
        throw new BleAdapterError(
          `Библиотека BLE недоступна: ${(err as Error).message}. ${BLUEZ_HINTS}`,
          'stack',
        );
      }
      this.noble = nobleModule.default ?? nobleModule;
    }
    if (this.noble.state === 'poweredOn') return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.noble.removeListener?.('stateChange', onState);
        reject(
          new BleAdapterError(
            `BlueZ/адаптер не перешёл в poweredOn за ${timeoutMs} мс. ${BLUEZ_HINTS}`,
            'stack',
          ),
        );
      }, timeoutMs);
      const onState = (state: string) => {
        if (state === 'poweredOn') {
          clearTimeout(timer);
          resolve();
        } else if (state === 'unsupported' || state === 'unauthorized') {
          clearTimeout(timer);
          reject(new BleAdapterError(`BlueZ/адаптер в состоянии "${state}". ${BLUEZ_HINTS}`, 'stack'));
        }
      };
      this.noble.once('stateChange', onState);
      queueMicrotask(() => {
        if (this.noble.state === 'poweredOn') {
          clearTimeout(timer);
          this.noble.removeListener?.('stateChange', onState);
          resolve();
        }
      });
    });
  }

  /** Сканирование с фильтром по NUS-сервису и/или подстроке имени (task 3.1). */
  async scan(options: ScanOptions): Promise<DiscoveredDevice[]> {
    await this.ensureStack();
    const found = new Map<string, DiscoveredDevice>();
    const onDiscover = (peripheral: any) => {
      const mac: string = peripheral.address ?? peripheral.id;
      const name: string = peripheral.advertisement?.localName ?? peripheral.name ?? '';
      if (options.nameFilter && !name.toLowerCase().includes(options.nameFilter.toLowerCase())) {
        return;
      }
      const device: DiscoveredDevice = { mac, name, rssi: peripheral.rssi ?? 0 };
      const prev = found.get(mac);
      if (!prev || device.rssi > prev.rssi) found.set(mac, device);
    };
    this.noble.on('discover', onDiscover);
    try {
      await this.noble.startScanningAsync([NUS_SERVICE_UUID], false);
      await new Promise((r) => setTimeout(r, options.timeoutMs));
    } catch (err) {
      throw new BleAdapterError(`Сканирование не удалось: ${(err as Error).message}. ${BLUEZ_HINTS}`, 'stack');
    } finally {
      try {
        await this.noble.stopScanningAsync();
      } catch (err) {
        this.log.warn('stopScanningAsync не отработал', err);
      }
      this.noble.removeListener('discover', onDiscover);
    }
    return [...found.values()];
  }

  /**
   * Подключение: connect → discovery NUS → подписка TX (notify) →
   * готовность к записи в RX (task 3.2).
   */
  async connect(mac: string): Promise<void> {
    await this.ensureStack();
    if (this.peripheral && this.peripheral.state === 'connected' && this.connectedMac === mac) {
      return;
    }
    await this.disconnect().catch(() => undefined);
    let target: any;
    const withTimeout = <T>(p: Promise<T>, ms: number, label: string): Promise<T> =>
      Promise.race([
        p,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`${label}: превышено ${ms} мс`)), ms).unref(),
        ),
      ]);
    // Как establish_connection(max_attempts=3) в skykettle-ha: чайник, занятый
    // телефоном, рвёт соединение (le-connection-abort-by-local) — пробуем снова.
    // Паузы растущие: BlueZ может ещё держать отменённый ConnectDevice («In Progress»).
    const connectDelays = [0, 1500, 3000, 5000];
    for (let attempt = 0; ; attempt++) {
      try {
        // BlueZ ConnectDevice работает и без предварительного скана (устройство в радиусе)
        target = await withTimeout(this.noble.connectAsync(mac), 15000, 'ConnectDevice');
        break;
      } catch (err) {
        if (attempt >= connectDelays.length - 1) {
          throw new BleAdapterError(
            `Не удалось подключиться к ${mac}: ${(err as Error).message}. ` +
              'Убедитесь, что чайник включён, рядом и не занят телефоном ' +
              '(закройте приложение REDMOND).',
            'not-found',
          );
        }
        this.log.warn(
          `Подключение к ${mac}: попытка ${attempt + 1} не удалась ` +
            `(${(err as Error).message}), повтор через ${connectDelays[attempt + 1]} мс`,
        );
        await new Promise((r) => setTimeout(r, connectDelays[attempt + 1]));
      }
    }
    target.on('mtu', (mtu: number) => {
      this.log.info(`Negotiated MTU: ${mtu}`);
      if (mtu >= 23) this.mtu = mtu;
    });
    if (typeof target.mtu === 'number' && target.mtu >= 23) this.mtu = target.mtu;
    // Как в skykettle-ha (bleak): ищем RX/TX по UUID характеристик среди ВСЕХ
    // сервисов — часть R4S-устройств не перечисляет NUS в primary-дискавери.
    let rx: any = null;
    let tx: any = null;
    const services: any[] = await withTimeout(target.discoverServicesAsync(), 20000, 'GATT discovery');
    for (const service of services) {
      let chars: any[] = [];
      try {
        chars = await service.discoverCharacteristicsAsync();
      } catch (err) {
        this.log.debug(`discoverCharacteristics(${service.uuid}) не удалась`, err);
      }
      rx ??= chars.find((c: any) => uuidEq(c.uuid, UART_RX_CHARACTERISTIC_UUID)) ?? null;
      tx ??= chars.find((c: any) => uuidEq(c.uuid, UART_TX_CHARACTERISTIC_UUID)) ?? null;
      if (rx && tx) break;
    }
    if (!rx || !tx) {
      const listed = services.map((s: any) => s.uuid).join(', ') || 'нет';
      await target.disconnectAsync().catch(() => undefined);
      throw new BleAdapterError(
        `Устройство ${mac} не предоставляет RX/TX NUS-характеристики (сервисы: ${listed}) — это не SkyKettle?`,
        'nus',
      );
    }
    tx.on('data', (data: Buffer) => this.notifyCb?.(data));
    await tx.subscribeAsync();
    target.on('disconnect', (reason: unknown) => {
      this.log.warn(`Соединение с ${mac} разорвано (${String(reason)})`);
      this.peripheral = null;
      this.rx = null;
      this.tx = null;
      this.disconnectCb?.(mac);
    });
    this.peripheral = target;
    this.rx = rx;
    this.tx = tx;
    this.connectedMac = mac;
    this.log.info(`Подключено к ${mac}, MTU=${this.mtu}`);
  }

  /** Запись кадра в RX: write-with-response, fallback write-without-response;
   * фрагментация по `mtu - 3` для длинных кадров (task 3.2). */
  async write(frame: Buffer): Promise<void> {
    if (!this.peripheral || this.peripheral.state !== 'connected' || !this.rx) {
      throw new BleAdapterError('Нет подключения к чайнику', 'disconnected');
    }
    const tryChunk = async (chunk: Buffer): Promise<void> => {
      try {
        await this.rx.writeAsync(chunk, false);
      } catch (err) {
        this.log.debug('write-with-response не прошёл, пробуем without-response', err);
        try {
          await this.rx.writeAsync(chunk, true);
        } catch (err2) {
          throw new BleAdapterError(`Запись в RX не удалась: ${(err2 as Error).message}`, 'io');
        }
      }
    };
    if (frame.length <= this.mtu - 3) {
      await tryChunk(frame);
      return;
    }
    // Кадр длиннее MTU-3: чайник держит ATT MTU 23, а его UART-парсер
    // перебирает поток по границам 0x55..0xAA. Приложение на телефоне пишет
    // именно так — чанками WITHOUT RESPONSE (long-write/prepare-write прошивка
    // не понимает и BlueZ зависает — проверено на RK-G200S, task 3.4).
    for (const chunk of chunkFrame(frame, this.mtu)) {
      try {
        await this.rx.writeAsync(chunk, true);
      } catch (err) {
        this.log.debug('without-response чанк не прошёл, пробуем с ответом', err);
        try {
          await this.rx.writeAsync(chunk, false);
        } catch (err2) {
          throw new BleAdapterError(`Запись в RX не удалась: ${(err2 as Error).message}`, 'io');
        }
      }
      await new Promise((r) => setTimeout(r, 12)); // пауза между чанками
    }
  }

  async disconnect(): Promise<void> {
    if (this.peripheral) {
      try {
        await this.peripheral.disconnectAsync();
      } catch (err) {
        this.log.warn('Ошибка при плановом отключении', err);
      }
    }
    this.peripheral = null;
    this.rx = null;
    this.tx = null;
    this.connectedMac = null;
  }
}
