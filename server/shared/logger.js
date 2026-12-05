const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };

function resolveMinLevel() {
  const envLevel = (process.env.LOG_LEVEL || '').toLowerCase();
  if (envLevel && envLevel in LEVELS) return LEVELS[envLevel];
  if (process.env.NODE_ENV === 'test') return LEVELS.error;
  return LEVELS.info;
}

export function createLogger(baseMeta = {}) {
  const minLevel = resolveMinLevel();

  function emit(level, event, meta = {}) {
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

export const logger = createLogger({ service: 'anymath' });
