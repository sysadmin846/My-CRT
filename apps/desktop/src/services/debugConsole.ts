import { debugLog, isTauriRuntime } from './coreBridge';

let installed = false;

const safeToString = (value: unknown): string => {
  if (value instanceof Error) {
    return value.stack || value.message || 'Error';
  }
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  if (value === null || value === undefined) return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
};

const formatArgs = (args: unknown[]): string => {
  const raw = args.map(safeToString).join(' ');
  // 避免日志文件被意外刷爆（简单截断）
  return raw.length > 4000 ? raw.slice(0, 4000) + '…(truncated)' : raw;
};

export function installDebugConsole(): void {
  if (installed) return;
  installed = true;

  if (!isTauriRuntime()) return;

  const originalWarn = console.warn.bind(console);
  const originalError = console.error.bind(console);

  console.warn = (...args: unknown[]) => {
    originalWarn(...args);
    void debugLog('warn', `[console.warn] ${formatArgs(args)}`).catch(() => {});
  };

  console.error = (...args: unknown[]) => {
    originalError(...args);
    void debugLog('error', `[console.error] ${formatArgs(args)}`).catch(() => {});
  };

  window.addEventListener('error', (ev) => {
    const stack = (ev as any)?.error?.stack ? `\n${(ev as any).error.stack}` : '';
    void debugLog('error', `[window.error] ${ev.message}${stack}`).catch(() => {});
  });

  window.addEventListener('unhandledrejection', (ev) => {
    void debugLog('error', `[unhandledrejection] ${safeToString((ev as PromiseRejectionEvent).reason)}`).catch(() => {});
  });
}

