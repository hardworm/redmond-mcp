/** Фрагментация кадров под negotiated ATT MTU (design.md §1.6). */

export const ATT_HEADER_OVERHEAD = 3; // prepare/execute write: attr handle 2 + op 1

/**
 * Разбить кадр на фрагменты не длиннее `mtu - 3` байт.
 * При MTU=23 (дефолт ATT) лимит — 20 байт, как в классическом BLE.
 */
export function chunkFrame(frame: Buffer, mtu: number): Buffer[] {
  const limit = mtu - ATT_HEADER_OVERHEAD;
  if (limit <= 0) {
    throw new Error(`Некорректный MTU ${mtu}: лимит записи должен быть > 0`);
  }
  if (frame.length <= limit) return [Buffer.from(frame)];
  const chunks: Buffer[] = [];
  for (let offset = 0; offset < frame.length; offset += limit) {
    chunks.push(Buffer.from(frame.subarray(offset, offset + limit)));
  }
  return chunks;
}
