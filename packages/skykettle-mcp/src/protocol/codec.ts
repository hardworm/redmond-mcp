/**
 * Кодек кадров протокола SkyKettle (design.md §1.3–1.4).
 * Кадр: [0x55, packageId, commandId, payload..., 0xAA].
 * packageId инкрементируется по правилу (packageId + 1) % 256 (increaseByte).
 * Контрольной суммы нет; границы — 0x55/0xAA.
 */

export const PACKET_START = 0x55;
export const PACKET_END = 0xaa;

/** increaseByte из приложения: (x + 1) % 256 (bundle.js:1394879). */
export function increaseByte(value: number): number {
  return (value + 1) % 256;
}

/** Собрать кадр команды. */
export function buildFrame(
  packageId: number,
  commandId: number,
  payload: Buffer | number[] = Buffer.alloc(0),
): Buffer {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const frame = Buffer.alloc(body.length + 3);
  frame.writeUInt8(PACKET_START, 0);
  frame.writeUInt8(packageId & 0xff, 1);
  frame.writeUInt8(commandId & 0xff, 2);
  body.copy(frame, 3);
  return Buffer.concat([frame, Buffer.from([PACKET_END])]);
}

/**
 * Заголовок кадра — первые 3 байта (startByte, packageId, commandId),
 * сопоставление ответа с запросом по uint24 LE (isValidPackage, bundle.js:1394888).
 */
export function frameHeader(frame: Buffer): number {
  return frame.readUIntLE(0, 3);
}

/**
 * Инкрементальный разбор потока уведомлений: кадры выделяются по границам
 * 0x55...0xAA, байты вне кадров (мусор) отбрасываются.
 *
 * Ограничение (совпадает с упрощением приложения для фиксированных схем):
 * кадр завершается первым 0xAA, встреченным не ранее чем через 3 байта после
 * 0x55. Если payload может содержать 0xAA, нужен разбор по схеме команды —
 * это выясняется только при верификации на устройстве (task 3.4).
 */
export class FrameParser {
  private buffer: Buffer = Buffer.alloc(0);

  /** Скормить входящие байты; вернуть список полностью собранных кадров. */
  feed(data: Buffer): Buffer[] {
    this.buffer =
      this.buffer.length === 0 ? Buffer.from(data) : Buffer.concat([this.buffer, data]);
    const frames: Buffer[] = [];
    for (;;) {
      const start = this.buffer.indexOf(PACKET_START);
      if (start === -1) {
        // мусора после 0xAA нет — весь буфер неинтересен
        this.buffer = Buffer.alloc(0);
        break;
      }
      if (start > 0) {
        // отбрасываем байты перед началом кадра
        this.buffer = this.buffer.subarray(start);
      }
      // минимальный кадр: start, packageId, commandId, end → 0xAA начиная с offset 3
      const end = this.buffer.indexOf(PACKET_END, 3);
      if (end === -1) {
        // неполный кадр — ждём продолжение
        break;
      }
      frames.push(Buffer.from(this.buffer.subarray(0, end + 1)));
      this.buffer = this.buffer.subarray(end + 1);
    }
    return frames;
  }

  /** Сбросить накопленный буфер (например, при реконнекте). */
  reset(): void {
    this.buffer = Buffer.alloc(0);
  }
}
