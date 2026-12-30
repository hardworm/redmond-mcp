import { describe, expect, it } from 'vitest';
import { buildFrame, frameHeader, FrameParser, increaseByte, PACKET_END, PACKET_START } from '../src/protocol/codec.js';

describe('codec', () => {
  it('собирает кадр [0x55, packageId, commandId, payload..., 0xAA]', () => {
    const frame = buildFrame(0x07, 0x2a, Buffer.from([0x01, 0x50]));
    expect([...frame]).toEqual([PACKET_START, 0x07, 0x2a, 0x01, 0x50, PACKET_END]);
  });

  it('кадр без payload', () => {
    expect([...buildFrame(0, 0xff)]).toEqual([0x55, 0x00, 0xff, 0xaa]);
  });

  it('increaseByte: (x+1)%256', () => {
    expect(increaseByte(0)).toBe(1);
    expect(increaseByte(254)).toBe(255);
    expect(increaseByte(255)).toBe(0);
  });

  it('frameHeader читает первые 3 байта как uint24 LE', () => {
    const frame = buildFrame(0x12, 0x34);
    expect(frameHeader(frame)).toBe(0x341255);
  });
});

describe('FrameParser', () => {
  const parser = () => new FrameParser();

  it('выделяет кадр из потока', () => {
    const frames = parser().feed(Buffer.from([0x55, 0x01, 0x09, 0x01, 0x00, 0xaa]));
    expect(frames).toHaveLength(1);
    expect([...frames[0]]).toEqual([0x55, 0x01, 0x09, 0x01, 0x00, 0xaa]);
  });

  it('отбрасывает мусор между кадрами (spec: «Мусор в потоке уведомлений»)', () => {
    const p = parser();
    const frames = p.feed(
      Buffer.from([0xde, 0xad, 0x55, 0x01, 0x09, 0xaa, 0xbe, 0xef, 0x55, 0x02, 0x0a, 0xaa]),
    );
    expect(frames).toHaveLength(2);
    expect(frames[0][1]).toBe(0x01);
    expect(frames[1][1]).toBe(0x02);
  });

  it('склеивает кадр, пришедший частями (task 2.5 «пакет без хвоста»)', () => {
    const p = parser();
    expect(p.feed(Buffer.from([0x55, 0x03, 0x2a, 0x01]))).toHaveLength(0);
    const frames = p.feed(Buffer.from([0x00, 0xaa]));
    expect(frames).toHaveLength(1);
    expect([...frames[0]]).toEqual([0x55, 0x03, 0x2a, 0x01, 0x00, 0xaa]);
  });

  it('несколько кадров в одном уведомлении', () => {
    const frames = parser().feed(
      Buffer.from([0x55, 0x01, 0x09, 0xaa, 0x55, 0x02, 0x09, 0xaa]),
    );
    expect(frames).toHaveLength(2);
  });

  it('reset() сбрасывает недошедший хвост', () => {
    const p = parser();
    p.feed(Buffer.from([0x55, 0x99]));
    p.reset();
    expect(p.feed(Buffer.from([0x55, 0x01, 0x09, 0xaa]))).toHaveLength(1);
  });
});
