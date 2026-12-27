import { Component, useEffect, useState, type ReactNode } from 'react';
import {
  CLIENT_ERROR_AREAS,
  CLIENT_ERROR_KINDS,
  type ClientErrorArea,
  type ClientErrorKind,
} from '../../shared/contracts/client-errors';

const ENDPOINT = '/api/client-errors';
const DEDUPE_MS = 30_000;
const THROTTLE_MS = 60_000;
const MAX_PER_WINDOW = 4;
const CHUNK_ERROR_RE =
  /(?:Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Failed to load module script|Unable to load (?:module )?script|Loading chunk [^ ]+ failed|ChunkLoadError|Unable to preload (?:CSS|module)?)/i;

type ClientFailure = 'chunk' | 'render';

export function isChunkLoadError(error: unknown, depth = 0): boolean {
  if (depth > 4 || error == null) return false;
  if (typeof error === 'string') return CHUNK_ERROR_RE.test(error);
  if (typeof error !== 'object') return false;
  const { name, message, cause } = error as { name?: unknown; message?: unknown; cause?: unknown };
  return (
    name === 'ChunkLoadError' ||
    (typeof message === 'string' && CHUNK_ERROR_RE.test(message)) ||
    (cause != null && cause !== error && isChunkLoadError(cause, depth + 1))
  );
}

const AREA_PREFIXES: ReadonlyArray<readonly [ClientErrorArea, readonly string[]]> = [
  ['teacher', ['/teacher']],
  ['admin', ['/admin']],
  ['board', ['/boards', '/board']],
  ['assignment', ['/assignments', '/assignment', '/submissions', '/submission', '/homeworks', '/homework']],
  ['lesson', ['/notes', '/note', '/lessons', '/lesson']],
  ['landing', ['/landing', '/try', '/privacy', '/terms']],
];

export function resolveClientErrorArea(pathname: string): ClientErrorArea {
  let raw = typeof pathname === 'string' ? pathname : '';
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    try {
      raw = new URL(raw).pathname;
    } catch {
      return 'other';
    }
  }
  const pathOnly = raw.split(/[?#]/, 1)[0] ?? '';
  if (!pathOnly) return 'other';
  const withSlash = pathOnly.startsWith('/') ? pathOnly : `/${pathOnly}`;
  const normalized = withSlash.length > 1 ? withSlash.replace(/\/+$/, '') : '/';
  if (normalized === '/') return 'landing';
  for (const [area, prefixes] of AREA_PREFIXES) {
    if (prefixes.some((prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`))) return area;
  }
  return 'other';
}

interface ClientErrorReporterOptions {
  fetch?: typeof fetch | null;
  now?: () => number;
  isOnline?: () => boolean;
}

export interface ClientErrorReporter {
  report(kind: ClientErrorKind, area: ClientErrorArea): boolean;
}

export function createClientErrorReporter({
  fetch: fetchOption,
  now = Date.now,
  isOnline = () => typeof navigator === 'undefined' || navigator.onLine !== false,
}: ClientErrorReporterOptions = {}): ClientErrorReporter {
  const lastByKey = new Map<string, number>();
  const sentAt: number[] = [];
  let dispatching = false;

  return {
    report(kind, area) {
      if (!CLIENT_ERROR_KINDS.includes(kind) || !CLIENT_ERROR_AREAS.includes(area)) return false;
      const fetchImpl = fetchOption === undefined ? globalThis.fetch : fetchOption;
      if (typeof fetchImpl !== 'function' || dispatching || !isOnline()) return false;

      const time = now();
      const key = `${kind}:${area}`;
      const last = lastByKey.get(key);
      if (last !== undefined && time - last < DEDUPE_MS) return false;
      while (sentAt.length > 0 && time - (sentAt[0] ?? 0) >= THROTTLE_MS) sentAt.shift();
      if (sentAt.length >= MAX_PER_WINDOW) return false;

      lastByKey.set(key, time);
      sentAt.push(time);
      dispatching = true;
      try {
        void Promise.resolve(
          fetchImpl(ENDPOINT, {
            method: 'POST',
            body: JSON.stringify({ kind, area }),
            headers: { 'Content-Type': 'application/json' },
            credentials: 'omit',
            mode: 'same-origin',
            keepalive: true,
            referrerPolicy: 'no-referrer',
          }),
        ).catch(() => {});
      } catch {
        // Delivery failures must never throw or trigger another report.
      } finally {
        dispatching = false;
      }
      return true;
    },
  };
}

const defaultReporter = createClientErrorReporter();

type FailureListener = (failure: ClientFailure) => void;
let activeFailure: ClientFailure | null = null;
const failureListeners = new Set<FailureListener>();

function activateFailure(failure: ClientFailure): void {
  if (activeFailure === failure) return;
  activeFailure = failure;
  failureListeners.forEach((listener) => listener(failure));
}

function currentArea(getPathname?: () => string): ClientErrorArea {
  try {
    return resolveClientErrorArea(
      getPathname ? getPathname() : typeof window === 'undefined' ? '/' : window.location.pathname,
    );
  } catch {
    return 'other';
  }
}

function readEventError(event: unknown): unknown {
  if (!event || typeof event !== 'object') return event;
  const record = event as Record<string, unknown>;
  if ('error' in record) return record.error ?? record.message;
  return 'reason' in record ? record.reason : event;
}

type EventTargetLike = {
  addEventListener(type: string, listener: (event: unknown) => void): void;
  removeEventListener(type: string, listener: (event: unknown) => void): void;
};

interface InstallClientRecoveryOptions {
  target?: EventTargetLike;
  getPathname?: () => string;
  reporter?: ClientErrorReporter;
  onFailure?: (failure: ClientFailure) => void;
}

export function installClientRecoveryListeners({
  target: customTarget,
  getPathname,
  reporter = defaultReporter,
  onFailure = activateFailure,
}: InstallClientRecoveryOptions = {}): () => void {
  const target: EventTargetLike = customTarget ?? {
    addEventListener: (type, listener) => window.addEventListener(type, listener as EventListener),
    removeEventListener: (type, listener) => window.removeEventListener(type, listener as EventListener),
  };
  let signalled = false;

  const signalChunk = (): void => {
    // Never preventDefault: Vite must rethrow so the failed import rejects into React.
    reporter.report('chunk', currentArea(getPathname));
    if (signalled) return;
    signalled = true;
    onFailure('chunk');
  };
  const handle =
    (kind: ClientErrorKind) =>
    (event: unknown): void => {
      if (isChunkLoadError(readEventError(event))) {
        signalChunk();
        return;
      }
      reporter.report(kind, currentArea(getPathname));
    };
  const handleError = handle('error');
  const handleRejection = handle('rejection');

  target.addEventListener('vite:preloadError', signalChunk);
  target.addEventListener('error', handleError);
  target.addEventListener('unhandledrejection', handleRejection);
  return () => {
    target.removeEventListener('vite:preloadError', signalChunk);
    target.removeEventListener('error', handleError);
    target.removeEventListener('unhandledrejection', handleRejection);
  };
}

export function ClientRecovery({
  failure,
  online: onlineProp,
  onReload,
}: {
  failure: ClientFailure;
  online?: boolean;
  onReload?: () => void;
}) {
  const [status, setStatus] = useState<'online' | 'offline' | 'restored'>(() =>
    (onlineProp ?? (typeof navigator === 'undefined' || navigator.onLine !== false)) ? 'online' : 'offline',
  );

  useEffect(() => {
    if (onlineProp !== undefined) {
      setStatus(onlineProp ? 'online' : 'offline');
      return;
    }
    if (typeof window === 'undefined') return;
    setStatus(typeof navigator === 'undefined' || navigator.onLine !== false ? 'online' : 'offline');
    const onOnline = () => setStatus('restored');
    const onOffline = () => setStatus('offline');
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [onlineProp]);

  const isChunk = failure === 'chunk';
  return (
    <main className="page client-recovery">
      <div className="wrap">
        <section className="sheet client-recovery__card" role="alert" aria-labelledby="client-recovery-title">
          <h1 id="client-recovery-title">
            {isChunk ? 'Не удалось загрузить страницу' : 'Не удалось отобразить страницу'}
          </h1>
          <p className="client-recovery__text">
            {isChunk
              ? 'Возможно, приложение обновилось во время работы. Обновите страницу, чтобы загрузить актуальную версию.'
              : 'Произошла ошибка при отображении. Обновите страницу, чтобы попробовать снова.'}
          </p>
          {status === 'offline' && (
            <p className="notice notice--error" role="status">
              Нет соединения с интернетом. Проверьте подключение к сети.
            </p>
          )}
          {status === 'restored' && (
            <p className="notice notice--success" role="status">
              Соединение восстановлено. Нажмите «Обновить страницу».
            </p>
          )}
          <p className="meta">Черновики и сохранённые данные не будут удалены.</p>
          <div className="client-recovery__actions">
            <button
              type="button"
              className="btn"
              onClick={onReload ?? (() => window.location.reload())}
              disabled={status === 'offline'}
            >
              Обновить страницу
            </button>
          </div>
        </section>
      </div>
    </main>
  );
}

export class ClientRecoveryBoundary extends Component<
  { children?: ReactNode; reporter?: ClientErrorReporter; getPathname?: () => string },
  { failure: ClientFailure | null }
> {
  state = { failure: activeFailure };
  private unsubscribe: (() => void) | null = null;

  static getDerivedStateFromError(error: unknown) {
    return { failure: isChunkLoadError(error) ? 'chunk' : 'render' };
  }

  componentDidMount(): void {
    const listener: FailureListener = (failure) =>
      this.setState((current) => (current.failure ? current : { failure }));
    failureListeners.add(listener);
    this.unsubscribe = () => failureListeners.delete(listener);
    const active = activeFailure;
    if (active) this.setState((current) => (current.failure ? current : { failure: active }));
  }

  componentWillUnmount(): void {
    this.unsubscribe?.();
  }

  componentDidCatch(error: Error): void {
    (this.props.reporter ?? defaultReporter).report(
      isChunkLoadError(error) ? 'chunk' : 'render',
      currentArea(this.props.getPathname),
    );
  }

  render(): ReactNode {
    return this.state.failure ? <ClientRecovery failure={this.state.failure} /> : this.props.children;
  }
}
