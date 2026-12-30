/**
 * TransactionManager (design.md §1.6): очередь «одна команда за раз»,
 * таймаут ожидания ответа (по умолчанию 3000 мс, createTimeOut из приложения),
 * один ретрай, сопоставление ответа по первым 3 байтам (uint24 LE).
 */
import { buildFrame, frameHeader, FrameParser, increaseByte } from './codec.js';
import type { Logger } from '../logger.js';

export interface Transport {
  /** Записать кадр (или его фрагменты) в RX-характеристику. */
  write(frame: Buffer): Promise<void>;
}

export interface TransactionOptions {
  timeoutMs?: number;
  retries?: number;
  log?: Logger;
}

interface PendingTransaction {
  header: number;
  resolve: (response: Buffer) => void;
  reject: (err: Error) => void;
}

export class TransactionError extends Error {
  constructor(
    message: string,
    readonly kind: 'timeout' | 'disconnected' | 'write',
  ) {
    super(message);
    this.name = 'TransactionError';
  }
}

export class TransactionManager {
  readonly timeoutMs: number;
  private readonly retries: number;
  private readonly parser = new FrameParser();
  private readonly log?: Logger;
  private packageId = Math.floor(Math.random() * 256);
  private chain: Promise<unknown> = Promise.resolve();
  private pending: PendingTransaction | null = null;

  constructor(
    private readonly transport: Transport,
    options: TransactionOptions = {},
  ) {
    this.timeoutMs = options.timeoutMs ?? 3000;
    this.retries = options.retries ?? 1;
    this.log = options.log;
  }

  /** Передать входящие байты уведомлений; сопоставляет с ожидающей транзакцией. */
  handleNotify(data: Buffer): void {
    for (const frame of this.parser.feed(data)) {
      if (this.pending && frameHeader(frame) === this.pending.header) {
        const { resolve } = this.pending;
        this.pending = null;
        resolve(frame);
      } else {
        this.log?.debug('Уведомление не соответствует транзакции, игнорируем', {
          frame: frame.toString('hex'),
        });
      }
    }
  }

  /** Отправить команду и дождаться ответа. Вызовы сериализуются. */
  send(commandId: number, payload: Buffer = Buffer.alloc(0)): Promise<Buffer> {
    const task = () => this.sendOnce(commandId, payload);
    const result = this.chain.then(task, task);
    // цепочка не должна «падать» из-за ошибок предыдущих команд
    this.chain = result.catch(() => undefined);
    return result;
  }

  /** Отправить произвольный готовый кадр (send_raw): без ретраев,
   * ответ сопоставляется по первым 3 байтам запроса. */
  sendRaw(frame: Buffer): Promise<Buffer> {
    const task = () => {
      if (frame.length < 4 || frame[0] !== 0x55 || frame[frame.length - 1] !== 0xaa) {
        return Promise.reject(new Error('Кадр должен начинаться с 0x55 и заканчиваться 0xAA (минимум 4 байта)'));
      }
      return this.attempt(frame).catch((err) => {
        if (err instanceof TransactionError && err.kind === 'timeout') {
          throw new TransactionError('Ответ на raw-кадр не получен', 'timeout');
        }
        throw err;
      });
    };
    const result = this.chain.then(task, task);
    this.chain = result.catch(() => undefined);
    return result;
  }

  /** Сброс состояния (обрыв связи): незавершённая транзакция отклоняется. */
  abort(reason: string): void {
    this.parser.reset();
    if (this.pending) {
      const { reject } = this.pending;
      this.pending = null;
      reject(new TransactionError(reason, 'disconnected'));
    }
  }

  get nextPackageId(): number {
    return this.packageId;
  }

  private async sendOnce(commandId: number, payload: Buffer): Promise<Buffer> {
    const frame = buildFrame(this.packageId, commandId, payload);
    this.packageId = increaseByte(this.packageId);
    let lastError: Error = new TransactionError('Нет ответа от устройства', 'timeout');
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      try {
        return await this.attempt(frame);
      } catch (err) {
        lastError = err as Error;
        if (err instanceof TransactionError && err.kind === 'disconnected') {
          throw err;
        }
        this.log?.warn(`Команда 0x${commandId.toString(16)}: попытка ${attempt + 1} не удалась`, lastError.message);
      }
    }
    throw lastError;
  }

  private attempt(frame: Buffer): Promise<Buffer> {
    return new Promise<Buffer>((resolve, reject) => {
      if (this.pending) {
        reject(new Error('Внутренняя ошибка: уже есть незавершённая транзакция'));
        return;
      }
      const header = frameHeader(frame);
      const timer = setTimeout(() => {
        if (this.pending?.header === header) {
          this.pending = null;
          reject(new TransactionError('Таймаут ожидания ответа от чайника', 'timeout'));
        }
      }, this.timeoutMs);
      this.pending = {
        header,
        resolve: (response) => {
          clearTimeout(timer);
          resolve(response);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      };
      this.transport.write(frame).catch((err) => {
        if (this.pending?.header === header) {
          this.pending = null;
          clearTimeout(timer);
        }
        reject(new TransactionError(`Ошибка записи в BLE: ${(err as Error).message}`, 'write'));
      });
    });
  }
}
