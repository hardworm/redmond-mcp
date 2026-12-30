/**
 * Аутентификация (design.md §1.7): Auth-команда commandId=0xFF с pairToken 8 байт.
 * generatePairToken из приложения — 8 случайных байт (bundle.js:1396821).
 */
import { randomBytes } from 'node:crypto';

export const AUTH_COMMAND_ID = 0xff;
export const PAIR_TOKEN_LENGTH = 8;

export function generatePairToken(): Buffer {
  return randomBytes(PAIR_TOKEN_LENGTH);
}

/** Разобрать фиксированный токен из env (hex, 16 hex-символов). */
export function parsePairTokenHex(hex: string): Buffer {
  const cleaned = hex.trim().toLowerCase();
  if (!/^[0-9a-f]+$/.test(cleaned) || cleaned.length !== PAIR_TOKEN_LENGTH * 2) {
    throw new Error(
      `SKYKETTLE_MCP_PAIR_TOKEN должен содержать ${PAIR_TOKEN_LENGTH * 2} hex-символов ` +
        `(8 байт), получено: "${hex}"`,
    );
  }
  return Buffer.from(cleaned, 'hex');
}

export function isPairToken(token: Buffer): boolean {
  return Buffer.isBuffer(token) && token.length === PAIR_TOKEN_LENGTH;
}
