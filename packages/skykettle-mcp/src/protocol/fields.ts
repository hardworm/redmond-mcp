/**
 * Типы полей payload (design.md §1.4–1.5, протокольный слой JSX-приложения:
 * FieldNumber/FieldNumberArray/FieldBoolean/FieldFloat, little-endian).
 */

export type FieldSpec =
  | { type: 'number'; size?: 1 | 2 | 3 | 4 }
  | { type: 'bool' }
  | { type: 'float' }
  | { type: 'bytes'; size: number }
  /** Выравнивающий байт схемы: кодируется нулём, при декоде — Buffer. */
  | { type: 'pad'; size: number };

export function fieldSize(field: FieldSpec): number {
  switch (field.type) {
    case 'number':
      return field.size ?? 1;
    case 'bool':
      return 1;
    case 'float':
      return 4;
    case 'bytes':
    case 'pad':
      return field.size;
  }
}

/** Закодировать набор именованных значений по схеме полей (упаковка подряд, LE). */
export function encodePayload(
  fields: Record<string, FieldSpec>,
  values: Record<string, number | boolean | Buffer>,
): Buffer {
  const parts: Buffer[] = [];
  for (const [name, field] of Object.entries(fields)) {
    if (field.type === 'pad') {
      parts.push(Buffer.alloc(field.size));
      continue;
    }
    const value = values[name];
    if (value === undefined) {
      throw new Error(`Поле "${name}" отсутствует в значениях payload`);
    }
    const part = Buffer.alloc(fieldSize(field));
    switch (field.type) {
      case 'number': {
        const size = field.size ?? 1;
        const num = Number(value);
        if (!Number.isInteger(num) || num < 0 || num >= 256 ** size) {
          throw new Error(`Поле "${name}": значение ${value} вне диапазона ${field.type}${size}`);
        }
        part.writeUIntLE(num, 0, size);
        break;
      }
      case 'bool':
        part.writeUInt8(value ? 1 : 0, 0);
        break;
      case 'float':
        part.writeFloatLE(Number(value), 0);
        break;
      case 'bytes': {
        const buf = Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'hex');
        if (buf.length !== field.size) {
          throw new Error(`Поле "${name}": ожидалось ${field.size} байт, получено ${buf.length}`);
        }
        buf.copy(part);
        break;
      }
    }
    parts.push(part);
  }
  return Buffer.concat(parts);
}

/** Декодировать payload по схеме полей. */
export function decodePayload(
  payload: Buffer,
  fields: Record<string, FieldSpec>,
): Record<string, number | boolean | Buffer> {
  const result: Record<string, number | boolean | Buffer> = {};
  let offset = 0;
  for (const [name, field] of Object.entries(fields)) {
    if (offset + fieldSize(field) > payload.length) {
      throw new Error(`Payload короче схемы: не хватает поля "${name}"`);
    }
    switch (field.type) {
      case 'number':
        result[name] = payload.readUIntLE(offset, field.size ?? 1);
        break;
      case 'bool':
        result[name] = payload.readUInt8(offset) !== 0;
        break;
      case 'float':
        result[name] = payload.readFloatLE(offset);
        break;
      case 'bytes':
      case 'pad':
        result[name] = Buffer.from(payload.subarray(offset, offset + field.size));
        break;
    }
    offset += fieldSize(field);
  }
  return result;
}
