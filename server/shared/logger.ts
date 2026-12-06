import type { AppLogger } from '../types.ts';

type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';

const LEVELS: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 99,
};

function isLogLevel(value: string): value is LogLevel {
  return value in LEVELS;
}

function resolveMinLevel(): number {
  const envLevel = (process.env.LOG_LEVEL || '').toLowerCase();
  if (envLevel && isLogLevel(envLevel)) return LEVELS[envLevel];
  if (process.env.NODE_ENV === 'test') return LEVELS.error;
  return LEVELS.info;
}

export function createLogger(baseMeta: Record<string, unknown> = {}): AppLogger {
  const minLevel = resolveMinLevel();

  function emit(level: Exclude<LogLevel, 'silent'>, event: string, meta: Record<string, unknown> = {}): void {
    if (LEVELS[level] < minLevel) return;
    const record = {
      ts: new Date().toISOString(),
      level,
      event,
      ...baseMeta,
      ...meta,
    };
    const line = JSON.stringify(record);
    if (level === 'error') console.error(line);
    else if (level === 'warn') console.warn(line);
    else console.log(line);
  }

  return {
    info: (event, meta) => emit('info', event, meta),
    warn: (event, meta) => emit('warn', event, meta),
    error: (event, meta) => emit('error', event, meta),
    child: (extraMeta = {}) => createLogger({ ...baseMeta, ...extraMeta }),
  };
}

export const logger: AppLogger = createLogger({ service: 'anymath' });
