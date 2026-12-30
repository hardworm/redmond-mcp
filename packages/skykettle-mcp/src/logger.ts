/** Логгер в stderr: stdio занят транспортом MCP (design.md §2.7). */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface Logger {
  debug(msg: string, ...args: unknown[]): void;
  info(msg: string, ...args: unknown[]): void;
  warn(msg: string, ...args: unknown[]): void;
  error(msg: string, ...args: unknown[]): void;
}

export function createLogger(level: LogLevel = 'info', stream = process.stderr): Logger {
  const threshold = LEVELS[level];
  const make =
    (lv: LogLevel) =>
    (msg: string, ...args: unknown[]): void => {
      if (LEVELS[lv] < threshold) return;
      const line = `[skykettle-mcp] ${lv.toUpperCase()}: ${msg}`;
      stream.write(
        args.length ? `${line} ${args.map((a) => (a instanceof Error ? a.message : String(a))).join(' ')}\n` : `${line}\n`,
      );
    };
  return {
    debug: make('debug'),
    info: make('info'),
    warn: make('warn'),
    error: make('error'),
  };
}
