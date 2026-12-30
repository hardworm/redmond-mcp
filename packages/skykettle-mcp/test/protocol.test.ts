import { describe, expect, it } from 'vitest';
import { generatePairToken, PAIR_TOKEN_LENGTH, parsePairTokenHex } from '../src/protocol/auth.js';
import { buildFrame } from '../src/protocol/codec.js';
import { chunkFrame } from '../src/ble/chunking.js';
import { decodePayload, encodePayload } from '../src/protocol/fields.js';

describe('auth', () => {
  it('генерирует 8 случайных байт', () => {
    const token = generatePairToken();
    expect(token).toHaveLength(PAIR_TOKEN_LENGTH);
    expect(generatePairToken().toString('hex')).not.toBe(token.toString('hex'));
  });

  it('парсит фиксированный hex-токен', () => {
    expect(parsePairTokenHex('0011223344556677').toString('hex')).toBe('0011223344556677');
  });

  it('отклоняет некорректный токен', () => {
    expect(() => parsePairTokenHex('0011')).toThrow('16 hex');
    expect(() => parsePairTokenHex('zz11223344556677')).toThrow('16 hex');
  });

  it('Auth-кадр: [0x55, packageId, 0xFF, token(8), 0xAA]', () => {
    const token = Buffer.from('0011223344556677', 'hex');
    const frame = buildFrame(0x05, 0xff, token);
    expect(frame).toHaveLength(12);
    expect(frame[2]).toBe(0xff);
    expect(frame.subarray(3, 11).toString('hex')).toBe('0011223344556677');
    expect(frame[11]).toBe(0xaa);
  });
});

describe('chunkFrame', () => {
  it('короткий кадр — один фрагмент (MTU 23 → лимит 20)', () => {
    const frame = Buffer.alloc(12, 0x42);
    expect(chunkFrame(frame, 23)).toHaveLength(1);
  });

  it('длинный кадр дробится по mtu-3 в порядке возрастания offset', () => {
    const frame = Buffer.alloc(45, 0);
    const chunks = chunkFrame(frame, 23);
    expect(chunks.map((c) => c.length)).toEqual([20, 20, 5]);
    expect(Buffer.concat(chunks).equals(frame)).toBe(true);
  });

  it('большой MTU 517 → лимит 514', () => {
    expect(chunkFrame(Buffer.alloc(514), 517)).toHaveLength(1);
    expect(chunkFrame(Buffer.alloc(515), 517)).toHaveLength(2);
  });

  it('проверяет корректность MTU', () => {
    expect(() => chunkFrame(Buffer.alloc(5), 3)).toThrow('MTU');
  });
});

describe('payload fields', () => {
  it('number LE + bool + bytes: encode/decode', () => {
    const fields = {
      program: { type: 'number', size: 1 } as const,
      temperature: { type: 'number', size: 2 } as const,
      enabled: { type: 'bool' } as const,
      token: { type: 'bytes', size: 4 } as const,
    };
    const buf = encodePayload(fields, {
      program: 2,
      temperature: 0x1234,
      enabled: true,
      token: Buffer.from('deadbeef', 'hex'),
    });
    expect(buf.toString('hex')).toBe('02341201deadbeef');
    const decoded = decodePayload(buf, fields);
    expect(decoded.program).toBe(2);
    expect(decoded.temperature).toBe(0x1234);
    expect(decoded.enabled).toBe(true);
    expect((decoded.token as Buffer).toString('hex')).toBe('deadbeef');
  });

  it('валидация диапазона и длины', () => {
    expect(() => encodePayload({ v: { type: 'number', size: 1 } }, { v: 256 })).toThrow('диапазон');
    expect(() => encodePayload({ v: { type: 'bytes', size: 2 } }, { v: Buffer.alloc(3) })).toThrow('байт');
  });

  it('pad-поля: выравнивание struct SET_MAIN_MODE (17 байт)', () => {
    const fields = {
      mode: { type: 'number', size: 1 } as const,
      _pad1: { type: 'pad', size: 1 } as const,
      temperature: { type: 'number', size: 1 } as const,
      _pad2: { type: 'pad', size: 11 } as const,
      boilTimeRaw: { type: 'number', size: 1 } as const,
      _pad3: { type: 'pad', size: 2 } as const,
    };
    const buf = encodePayload(fields, { mode: 1, temperature: 80, boilTimeRaw: 0x80 });
    expect(buf).toHaveLength(17);
    expect(buf.toString('hex')).toBe('010050' + '00'.repeat(11) + '800000');
    const decoded = decodePayload(buf, fields);
    expect(decoded.mode).toBe(1);
    expect(decoded.temperature).toBe(80);
    expect(decoded.boilTimeRaw).toBe(0x80);
  });
});
