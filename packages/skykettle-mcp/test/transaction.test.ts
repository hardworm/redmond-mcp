import { describe, expect, it } from 'vitest';
import { TransactionError, TransactionManager } from '../src/protocol/transaction.js';

/** Транспорт-заглушка: пишет кадры, эмитит ответы по переключателю. */
class MockTransport {
  written: Buffer[] = [];
  respond = true;
  delayMs = 0;

  async write(frame: Buffer): Promise<void> {
    this.written.push(frame);
    if (this.respond) {
      const response = Buffer.from([frame[0], frame[1], frame[2], 0x01, 0x00, 0xaa]);
      setTimeout(() => this.tm?.handleNotify(response), this.delayMs);
    }
  }

  tm: TransactionManager | null = null;
  /** Ответить «вручную» произвольным кадром. */
  notify(frame: Buffer): void {
    this.tm?.handleNotify(frame);
  }
}

const manager = (transport: MockTransport, opts = {}) => {
  const tm = new TransactionManager(transport, { timeoutMs: 100, retries: 1, ...opts });
  transport.tm = tm;
  return tm;
};

describe('TransactionManager', () => {
  it('отправка и сопоставление ответа по первым 3 байтам', async () => {
    const t = new MockTransport();
    const tm = manager(t);
    const response = await tm.send(0x09);
    expect([...response]).toEqual([0x55, t.written[0][1], 0x09, 0x01, 0x00, 0xaa]);
  });

  it('packageId инкрементируется между командами', async () => {
    const t = new MockTransport();
    const tm = manager(t);
    await tm.send(0x09);
    const first = t.written[0][1];
    await tm.send(0x0a);
    expect(t.written[1][1]).toBe((first + 1) % 256);
  });

  it('ответ с чужим commandId игнорируется, затем принимается подходящий', async () => {
    const t = new MockTransport();
    t.respond = false;
    const tm = manager(t);
    const promise = tm.send(0x09);
    await new Promise((r) => setTimeout(r, 10));
    t.notify(Buffer.from([0x55, 0xff, 0x11, 0x01, 0x00, 0xaa])); // чужой
    const written = t.written[0];
    t.notify(Buffer.from([0x55, written[1], 0x09, 0x01, 0x00, 0xaa])); // наш
    await expect(promise).resolves.toBeTruthy();
  });

  it('таймаут → один ретрай → успех (spec: «Таймаут ответа»)', async () => {
    const t = new MockTransport();
    const tm = manager(t);
    let firstAttempt = true;
    t.write = async function (frame: Buffer) {
      t.written.push(frame);
      if (firstAttempt) {
        firstAttempt = false; // молчим
        return;
      }
      setTimeout(() => t.notify(Buffer.from([frame[0], frame[1], frame[2], 1, 0, 0xaa])), 5);
    };
    await tm.send(0x09);
    expect(t.written).toHaveLength(2); // исходная + повтор
  });

  it('оба раза таймаут → ошибка TransactionError, очередь разблокирована', async () => {
    const t = new MockTransport();
    const tm = manager(t);
    // первые два write (основной + ретрай) молчат, третий (следующая команда) отвечает
    t.write = async (frame: Buffer) => {
      t.written.push(frame);
      if (t.written.length <= 2) return;
      setTimeout(() => t.notify(Buffer.from([frame[0], frame[1], frame[2], 1, 0, 0xaa])), 5);
    };
    await expect(tm.send(0x09)).rejects.toThrow(TransactionError);
    expect(t.written).toHaveLength(2);
    // следующая команда работает — очередь не заблокирована
    await expect(tm.send(0x0a)).resolves.toBeTruthy();
  });

  it('дубликат ответа не завершает транзакцию повторно (task 2.5)', async () => {
    const t = new MockTransport();
    t.respond = false;
    const tm = manager(t);
    const promise = tm.send(0x09);
    await new Promise((r) => setTimeout(r, 10));
    const written = t.written[0];
    const resp = Buffer.from([0x55, written[1], 0x09, 0x01, 0x00, 0xaa]);
    t.notify(resp);
    t.notify(resp); // дубликат — не должен упасть
    await expect(promise).resolves.toBeTruthy();
    // и следующая команда не «видит» lingering pending
    t.respond = true;
    await expect(tm.send(0x0a)).resolves.toBeTruthy();
  });

  it('abort отклоняет незавершённую транзакцию', async () => {
    const t = new MockTransport();
    t.respond = false;
    const tm = manager(t);
    const promise = tm.send(0x09);
    await new Promise((r) => setTimeout(r, 10));
    tm.abort('обрыв');
    await expect(promise).rejects.toThrow('обрыв');
  });

  it('sendRaw валидирует границы кадра и ждёт ответ по header', async () => {
    const t = new MockTransport();
    const tm = manager(t);
    await expect(tm.sendRaw(Buffer.from([0x11, 0x22]))).rejects.toThrow('0x55');
    const frame = Buffer.from([0x55, 0x77, 0xff, 0xaa]);
    const response = await tm.sendRaw(frame);
    expect(response[2]).toBe(0xff);
  });

  it('вызовы сериализуются: вторая команда стартует после ответа на первую', async () => {
    const t = new MockTransport();
    t.respond = false;
    const tm = manager(t);
    const p1 = tm.send(0x09);
    const p2 = tm.send(0x0a);
    await new Promise((r) => setTimeout(r, 20));
    expect(t.written).toHaveLength(1); // вторая ещё не отправлена
    const w = t.written[0];
    t.notify(Buffer.from([0x55, w[1], 0x09, 1, 0, 0xaa]));
    await p1;
    t.respond = true;
    await p2;
    expect(t.written).toHaveLength(2);
  });
});
