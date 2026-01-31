import React, { useEffect, useRef } from 'react';
import '@xterm/xterm/css/xterm.css';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { connect, onCoreEvent, resize, write } from '../services/coreBridge';
import { useSettingsStore } from '../state/settings.store';

interface XTermViewProps {
  sessionId: string;
  active: boolean;
  highlightEnabled?: boolean | null;
  terminalForegroundOverrideEnabled?: boolean | null;
}

const getCssVar = (name: string): string => {
  if (typeof window === 'undefined') return '';
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
};

const hexToRgb = (hex: string): { r: number; g: number; b: number } | null => {
  const cleaned = hex.replace('#', '').trim();
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) return null;
  const r = parseInt(cleaned.slice(0, 2), 16);
  const g = parseInt(cleaned.slice(2, 4), 16);
  const b = parseInt(cleaned.slice(4, 6), 16);
  return { r, g, b };
};

const parseRegexPattern = (pattern: string): { source: string; flags: string } => {
  const trimmed = pattern.trim();
  const match = trimmed.match(/^\/(.+)\/([a-z]*)$/i);
  if (match) {
    const flags = match[2] || '';
    return { source: match[1], flags: flags.includes('g') ? flags : `${flags}g` };
  }
  return { source: trimmed, flags: 'g' };
};

const MAX_AUTO_RECONNECT_ATTEMPTS = 5;

const getReconnectDelayMs = (attempt: number): number => {
  // 指数退避：1s, 2s, 4s, 8s, 8s（封顶），避免频繁重连导致 UI 卡顿/后台压力
  const base = 1000;
  const max = 8000;
  const computed = base * Math.pow(2, Math.max(0, attempt - 1));
  return Math.min(max, Math.round(computed));
};

const isPermanentConnectionError = (message: string | null | undefined): boolean => {
  const m = (message ?? '').trim();
  if (!m) return false;
  // 永久错误：重试也无意义（需要用户处理）
  const permanentHints = ['未找到密码', '认证失败', '主机指纹不匹配', '主机指纹校验失败', '会话不存在'];
  return permanentHints.some((h) => m.includes(h));
};

const replaceOutsideAnsiSgr = (input: string, regex: RegExp, replace: (match: string) => string): string => {
  // 匹配最常见的 SGR 序列：ESC[...m（我们自己的高亮也只会生成这一类）
  const ansiSgr = /\x1b\[[0-9;]*m/g;
  let lastIndex = 0;
  let out = '';

  // 如果没有任何 ANSI 序列，直接 replace（更快）
  if (!input.includes('\x1b')) {
    regex.lastIndex = 0;
    return input.replace(regex, replace);
  }

  let m: RegExpExecArray | null;
  while ((m = ansiSgr.exec(input))) {
    const before = input.slice(lastIndex, m.index);
    if (before) {
      regex.lastIndex = 0;
      out += before.replace(regex, replace);
    }
    out += m[0];
    lastIndex = m.index + m[0].length;
  }

  const tail = input.slice(lastIndex);
  if (tail) {
    regex.lastIndex = 0;
    out += tail.replace(regex, replace);
  }
  return out;
};

const getTrailingIncompleteAnsiEscape = (input: string): string | null => {
  // 目的：防止远端 ANSI 转义序列被分片（跨多个 event.data）时，我们在后续分片里插入高亮导致转义序列被破坏。
  // 这里只做轻量 CSI/OSC 识别即可满足大多数网络设备场景。
  let i = 0;
  while (i < input.length) {
    const esc = input.indexOf('\x1b', i);
    if (esc === -1) return null;
    if (esc + 1 >= input.length) return input.slice(esc);

    const next = input[esc + 1];
    if (next === '[') {
      // CSI：ESC[ ... <final byte 0x40-0x7E>
      let j = esc + 2;
      while (j < input.length) {
        const code = input.charCodeAt(j);
        if (code >= 0x40 && code <= 0x7e) {
          i = j + 1;
          break;
        }
        j += 1;
      }
      if (j >= input.length) return input.slice(esc);
      continue;
    }

    if (next === ']' || next === 'P' || next === 'X' || next === '^' || next === '_') {
      // OSC/DCS/SOS/PM/APC：以 BEL 或 ST(ESC \) 结束
      let j = esc + 2;
      while (j < input.length) {
        const code = input.charCodeAt(j);
        if (code === 0x07) {
          i = j + 1;
          break;
        }
        if (code === 0x1b && input[j + 1] === '\\') {
          i = j + 2;
          break;
        }
        j += 1;
      }
      if (j >= input.length) return input.slice(esc);
      continue;
    }

    // 其它两字节 ESC 序列：只要存在 next 即认为完整
    i = esc + 2;
  }

  return null;
};

const parseAnsiEscapeAt = (input: string, start: number): { end: number; isSgr: boolean; sgrParams: string | null } | null => {
  if (start < 0 || start >= input.length) return null;
  if (input[start] !== '\x1b') return null;
  if (start + 1 >= input.length) return null;

  const next = input[start + 1];
  if (next === '[') {
    // CSI：ESC[ ... <final byte 0x40-0x7E>
    let j = start + 2;
    while (j < input.length) {
      const code = input.charCodeAt(j);
      if (code >= 0x40 && code <= 0x7e) {
        const finalByte = input[j];
        const end = j + 1;
        const isSgr = finalByte === 'm';
        const sgrParams = isSgr ? input.slice(start + 2, j) : null;
        return { end, isSgr, sgrParams };
      }
      j += 1;
    }
    return null;
  }

  if (next === ']' || next === 'P' || next === 'X' || next === '^' || next === '_') {
    // OSC/DCS/SOS/PM/APC：以 BEL 或 ST(ESC \) 结束
    let j = start + 2;
    while (j < input.length) {
      const code = input.charCodeAt(j);
      if (code === 0x07) return { end: j + 1, isSgr: false, sgrParams: null };
      if (code === 0x1b && input[j + 1] === '\\') return { end: j + 2, isSgr: false, sgrParams: null };
      j += 1;
    }
    return null;
  }

  // 其它两字节 ESC 序列
  return { end: Math.min(input.length, start + 2), isSgr: false, sgrParams: null };
};

const updateForegroundRestoreFromSgr = (
  sgrParams: string | null,
  update: (nextForegroundRestore: string) => void,
): void => {
  // sgrParams 为 ESC[ 与 m 之间的内容；可能为空（ESC[m 等同于 0）
  const raw = (sgrParams ?? '').trim();
  const parts = raw.length === 0 ? ['0'] : raw.split(';');

  // 只跟踪前景色相关状态；因为我们的高亮只改变前景色，所以恢复前景色即可。
  let fg: string | null = null;
  let i = 0;
  while (i < parts.length) {
    const token = parts[i] ?? '';
    const n = token === '' ? 0 : Number(token);
    if (!Number.isFinite(n)) {
      i += 1;
      continue;
    }

    if (n === 0) {
      fg = '\x1b[39m';
      i += 1;
      continue;
    }
    if (n === 39) {
      fg = '\x1b[39m';
      i += 1;
      continue;
    }
    if ((n >= 30 && n <= 37) || (n >= 90 && n <= 97)) {
      fg = `\x1b[${n}m`;
      i += 1;
      continue;
    }
    if (n === 38) {
      const mode = Number(parts[i + 1] ?? NaN);
      if (mode === 5) {
        const idx = Number(parts[i + 2] ?? NaN);
        if (Number.isFinite(idx)) fg = `\x1b[38;5;${idx}m`;
        i += 3;
        continue;
      }
      if (mode === 2) {
        const r = Number(parts[i + 2] ?? NaN);
        const g = Number(parts[i + 3] ?? NaN);
        const b = Number(parts[i + 4] ?? NaN);
        if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) fg = `\x1b[38;2;${r};${g};${b}m`;
        i += 5;
        continue;
      }
    }
    i += 1;
  }

  if (fg) update(fg);
};

export const XTermView: React.FC<XTermViewProps> = ({
  sessionId,
  active,
  highlightEnabled,
  terminalForegroundOverrideEnabled,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const activeRef = useRef<boolean>(active);
  const connectRequestedRef = useRef<boolean>(false);
  const writeBlockedUntilRef = useRef<number>(0);
  const writeNotConnectedHintShownRef = useRef<boolean>(false);
  const highlightEnabledRef = useRef<boolean>(Boolean(highlightEnabled));
  const highlightRulesRef = useRef(useSettingsStore.getState().highlightRules);
  const ansiCarryRef = useRef<string>('');
  const foregroundRestoreRef = useRef<string>('\x1b[39m');
  const reconnectAttemptsRef = useRef<number>(0);
  const reconnectTimerRef = useRef<ReturnType<typeof window.setTimeout> | null>(null);
  const reconnectStoppedRef = useRef<boolean>(false);

  type ProcessedHighlightRule = {
    source: string;
    flags: string;
    needle: string | null;
    needleLower: string | null;
    rgb: { r: number; g: number; b: number };
  };

  const processedHighlightRulesRef = useRef<ProcessedHighlightRule[]>([]);
  const highlightDegradedHintShownRef = useRef<boolean>(false);
  const regexCacheRef = useRef<Map<string, RegExp | null>>(new Map());

  const theme = useSettingsStore((s) => s.theme);
  const terminalForegroundOverride = useSettingsStore((s) => s.terminalForegroundOverride);
  const terminalFontSize = useSettingsStore((s) => s.terminalFontSize);
  const highlightRules = useSettingsStore((s) => s.highlightRules);

  useEffect(() => {
    activeRef.current = active;
  }, [active]);

  useEffect(() => {
    highlightEnabledRef.current = Boolean(highlightEnabled);
  }, [highlightEnabled]);

  useEffect(() => {
    highlightRulesRef.current = highlightRules;
    regexCacheRef.current.clear();
    highlightDegradedHintShownRef.current = false;

    const processed: ProcessedHighlightRule[] = [];
    for (const rule of highlightRules) {
      if (!rule.enabled) continue;
      const p = rule.pattern?.trim();
      if (!p) continue;
      const rgb = hexToRgb(rule.color);
      if (!rgb) continue;

      const parsed = parseRegexPattern(p);

      // 轻量预筛选：从正则 source 前缀里提取一段“非元字符”的字面串（比如 %LINK- / interface）
      // 用于避免每次输出都对成百上千条规则做 replace 扫描，导致 UI 卡死。
      const metaChars = '\\\\.^$*+?()[]{}|';
      let needle = '';
      for (let i = 0; i < parsed.source.length; i += 1) {
        const ch = parsed.source[i];
        if (!ch) break;
        if (metaChars.includes(ch)) break;
        needle += ch;
      }
      needle = needle.trim();
      const finalNeedle = needle.length >= 2 ? needle : null;
      processed.push({
        source: parsed.source,
        flags: parsed.flags,
        needle: finalNeedle,
        needleLower: finalNeedle && parsed.flags.includes('i') ? finalNeedle.toLowerCase() : null,
        rgb,
      });
    }
    processedHighlightRulesRef.current = processed;
  }, [highlightRules]);

  useEffect(() => {
    if (!containerRef.current) return;

    const background = getCssVar('--terminal-bg') || '#0c0c0c';
    const defaultForeground = getCssVar('--text-secondary') || '#d1d5db';
    const foreground =
      terminalForegroundOverrideEnabled !== false ? (terminalForegroundOverride ?? defaultForeground) : defaultForeground;
    const cursor = getCssVar('--accent-emerald') || '#34d399';

    const term = new Terminal({
      cursorBlink: true,
      fontSize: terminalFontSize,
      fontFamily: 'Menlo, Monaco, "Cascadia Code", "Fira Code", monospace',
      theme: {
        background,
        foreground,
        cursor,
      },
      allowProposedApi: true,
    });

    const fitAddon = new FitAddon();
    const webLinks = new WebLinksAddon();
    term.loadAddon(fitAddon);
    term.loadAddon(webLinks);

    term.open(containerRef.current);
    fitAddon.fit();

    terminalRef.current = term;
    fitAddonRef.current = fitAddon;

    term.writeln(`\x1b[36m[core]\x1b[0m 连接中... (${sessionId})`);

    const unlistenPromise = onCoreEvent((event) => {
      if (event.sessionId !== sessionId) return;
      if (event.type === 'terminal:data') {
        // 已收到远端数据，可认为连接已建立（用于避免“未连接”时的写入刷屏）
        writeBlockedUntilRef.current = 0;
        writeNotConnectedHintShownRef.current = false;

        const rules = processedHighlightRulesRef.current;
        const enabled = highlightEnabledRef.current;
        if (!enabled || rules.length === 0) {
          term.write(event.data);
          return;
        }

        const data = event.data;
        const prevCarry = ansiCarryRef.current;
        const combinedForParse = prevCarry + data;
        const trailing = getTrailingIncompleteAnsiEscape(combinedForParse);
        if (trailing) ansiCarryRef.current = trailing.slice(-512);
        else ansiCarryRef.current = '';

        // 若上一帧以未闭合的 ANSI 转义序列结尾，本帧前缀很可能是其 continuation。
        // 这里不再“整帧跳过高亮”，而是仅跳过这段 continuation，后续正文仍可高亮。
        let highlightStart = 0;
        if (prevCarry) {
          const first = parseAnsiEscapeAt(combinedForParse, 0);
          if (!first) {
            term.write(data);
            return;
          }
          if (first.isSgr) {
            updateForegroundRestoreFromSgr(first.sgrParams, (fg) => {
              foregroundRestoreRef.current = fg;
            });
          }
          highlightStart = Math.max(0, first.end - prevCarry.length);
        }

        const prefixRaw = highlightStart > 0 ? data.slice(0, highlightStart) : '';
        const restRaw = highlightStart > 0 ? data.slice(highlightStart) : data;

        let lower: string | null = null;
        const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const budgetMs = 12;

        // ANSI-aware：只对“可打印文本片段”做高亮；ANSI 控制序列保持原样。
        let out = prefixRaw;
        let cursor = 0;
        while (cursor < restRaw.length) {
          const escIndex = restRaw.indexOf('\x1b', cursor);
          const textEnd = escIndex === -1 ? restRaw.length : escIndex;
          if (textEnd > cursor) {
            const text = restRaw.slice(cursor, textEnd);
            let segment = text;
            lower = null;

            for (const rule of rules) {
              const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
              if (now - startedAt > budgetMs) {
                if (!highlightDegradedHintShownRef.current) {
                  highlightDegradedHintShownRef.current = true;
                  term.writeln(`\r\n\x1b[33m[提示] 高亮规则较多，本次输出已降级处理（可在设置中关闭不需要的规则）\x1b[0m`);
                }
                break;
              }

              if (rule.needle) {
                if (rule.needleLower) {
                  if (!lower) lower = text.toLowerCase();
                  if (!lower.includes(rule.needleLower)) continue;
                } else {
                  if (!text.includes(rule.needle)) continue;
                }
              }

              const cacheKey = `${rule.source}__${rule.flags}`;
              let regex = regexCacheRef.current.get(cacheKey);
              if (regex === undefined) {
                try {
                  regex = new RegExp(rule.source, rule.flags);
                  // 防御：跳过“可匹配空串”的正则，避免在 replace 时产生大量零宽匹配导致卡死/输出爆炸
                  try {
                    const flagsNoG = rule.flags.replace(/g/g, '');
                    const probe = new RegExp(rule.source, flagsNoG);
                    if (probe.test('')) {
                      regex = null;
                    }
                  } catch {
                    // ignore
                  }
                } catch {
                  regex = null;
                }
                regexCacheRef.current.set(cacheKey, regex);
              }
              if (regex === null) continue;

              const prefix = `\x1b[38;2;${rule.rgb.r};${rule.rgb.g};${rule.rgb.b}m`;
              const suffix = foregroundRestoreRef.current;
              segment = replaceOutsideAnsiSgr(segment, regex, (m) => `${prefix}${m}${suffix}`);
            }

            out += segment;
          }

          if (escIndex === -1) break;

          const esc = parseAnsiEscapeAt(restRaw, escIndex);
          if (!esc) {
            out += restRaw.slice(escIndex);
            break;
          }
          const escSeq = restRaw.slice(escIndex, esc.end);
          out += escSeq;
          if (esc.isSgr) {
            updateForegroundRestoreFromSgr(esc.sgrParams, (fg) => {
              foregroundRestoreRef.current = fg;
            });
          }
          cursor = esc.end;
        }

        term.write(out);
        return;
      }
      if (event.type === 'terminal:status') {
        // 连接状态变更时，清理写入阻塞（避免状态恢复后仍无法输入）
        if (event.status === 'connected') {
          writeBlockedUntilRef.current = 0;
          writeNotConnectedHintShownRef.current = false;
        }

        // 若连接已恢复，清理自动重连状态
        if (event.status === 'connected') {
          reconnectAttemptsRef.current = 0;
          reconnectStoppedRef.current = false;
          if (reconnectTimerRef.current != null) {
            window.clearTimeout(reconnectTimerRef.current);
            reconnectTimerRef.current = null;
          }
        }

        const msg = event.message ? ` - ${event.message}` : '';
        const label =
          event.status === 'connecting'
            ? '连接中'
            : event.status === 'connected'
              ? '已连接'
              : event.status === 'disconnected'
                ? '已断开'
                : '错误';
        const color =
          event.status === 'connected'
            ? '32'
            : event.status === 'connecting'
              ? '36'
              : event.status === 'disconnected'
                ? '33'
                : '31';
        term.writeln(`\r\n\x1b[${color}m[${label}]${msg}\x1b[0m`);

        // 自动重连：默认开启；最多 5 次；遇到永久错误立即停止
        if (event.status === 'disconnected' || event.status === 'error') {
          const message = event.message ?? null;

          if (reconnectTimerRef.current != null) return;
          if (reconnectStoppedRef.current) return;

          if (isPermanentConnectionError(message)) {
            reconnectStoppedRef.current = true;
            term.writeln(`\r\n\x1b[31m[自动重连] 已停止：${message ?? '不可恢复错误'}\x1b[0m`);
            return;
          }

          const nextAttempt = reconnectAttemptsRef.current + 1;
          if (nextAttempt > MAX_AUTO_RECONNECT_ATTEMPTS) {
            reconnectStoppedRef.current = true;
            term.writeln(
              `\r\n\x1b[31m[自动重连] 已停止：已尝试 ${MAX_AUTO_RECONNECT_ATTEMPTS} 次仍未恢复（请检查网络/设备/认证）\x1b[0m`
            );
            return;
          }

          reconnectAttemptsRef.current = nextAttempt;
          const delayMs = getReconnectDelayMs(nextAttempt);
          term.writeln(`\r\n\x1b[33m[自动重连] ${Math.round(delayMs / 1000)}s 后重连（${nextAttempt}/${MAX_AUTO_RECONNECT_ATTEMPTS}）\x1b[0m`);

          reconnectTimerRef.current = window.setTimeout(() => {
            reconnectTimerRef.current = null;
            const t = terminalRef.current;
            const fit = fitAddonRef.current;
            const el = containerRef.current;
            if (!t) return;
            if (fit && el && el.clientWidth > 0 && el.clientHeight > 0) {
              fit.fit();
            }
            void connect(sessionId, t.cols, t.rows).catch((err) => {
              const m = err instanceof Error ? err.message : String(err);
              term.writeln(`\r\n\x1b[31m[自动重连] 触发失败：${m}\x1b[0m`);
            });
          }, delayMs);
        }
      }
    });

    void unlistenPromise
      .catch((err) => {
        console.error('[ui] listen core event failed', err);
      })
      .finally(() => {
        connectRequestedRef.current = true;
        void connect(sessionId, term.cols, term.rows).catch((err) => {
          console.error('[ui] connect failed', sessionId, err);
          term.writeln(`\x1b[31m连接失败: ${err instanceof Error ? err.message : String(err)}\x1b[0m`);
        });
      });

    const inputDisposable = term.onData((data) => {
      // 未连接时写入会失败；若用户持续按键会造成 IPC 与日志刷屏，导致 UI 卡死。
      if (Date.now() < writeBlockedUntilRef.current) return;
      void write(sessionId, data).catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        if (message.includes('会话未连接') || message.includes('会话已断开')) {
          // 短暂阻塞后续写入，避免刷屏；连接建立后会在 status/data 事件中自动解除。
          writeBlockedUntilRef.current = Date.now() + 500;
          if (!writeNotConnectedHintShownRef.current) {
            writeNotConnectedHintShownRef.current = true;
            term.writeln(`\r\n\x1b[33m[提示] 会话未连接，输入已忽略（请先完成连接/认证）\x1b[0m`);
          }
          return;
        }
        console.error('[ui] write failed', sessionId, err);
      });
    });

    const handleResize = () => {
      if (!terminalRef.current || !fitAddonRef.current || !containerRef.current) return;
      if (!activeRef.current) return;
      if (!connectRequestedRef.current) return;
      if (containerRef.current.clientWidth === 0 || containerRef.current.clientHeight === 0) return;
      fitAddon.fit();
      void resize(sessionId, term.cols, term.rows).catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        // 连接建立前 resize 可能会返回“会话未连接”，属于正常情况，避免刷屏。
        if (message.includes('会话未连接') || message.includes('会话已断开')) return;
        console.error('[ui] resize failed', sessionId, err);
      });
    };
    window.addEventListener('resize', handleResize);

    return () => {
      if (reconnectTimerRef.current != null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      window.removeEventListener('resize', handleResize);
      inputDisposable.dispose();
      void unlistenPromise.then((fn) => fn());
      term.dispose();
    };
  }, [sessionId]);

  // 激活时，主动 fit 一次，避免 display:none 切换导致尺寸不准
  useEffect(() => {
    if (!active) return;
    const term = terminalRef.current;
    const fitAddon = fitAddonRef.current;
    const el = containerRef.current;
    if (!term || !fitAddon || !el) return;
    if (el.clientWidth === 0 || el.clientHeight === 0) return;
    fitAddon.fit();
    if (!connectRequestedRef.current) return;
    void resize(sessionId, term.cols, term.rows).catch((err) => {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes('会话未连接') || message.includes('会话已断开')) return;
      console.error('[ui] resize failed', sessionId, err);
    });
  }, [active, sessionId]);

  // 全局主题/设置变化时更新终端主题（避免终端与应用主题不同步）
  useEffect(() => {
    const term = terminalRef.current;
    if (!term) return;
    const background = getCssVar('--terminal-bg') || (theme === 'dark' ? '#0c0c0c' : '#ffffff');
    const defaultForeground = getCssVar('--text-secondary') || (theme === 'dark' ? '#d1d5db' : '#1a1a1a');
    const foreground =
      terminalForegroundOverrideEnabled !== false ? (terminalForegroundOverride ?? defaultForeground) : defaultForeground;
    const cursor = getCssVar('--accent-emerald') || '#34d399';
    const next = { ...(term.options.theme ?? {}), background, foreground, cursor };
    term.options.theme = next;
  }, [theme, terminalForegroundOverride, terminalForegroundOverrideEnabled]);

  // 全局字体大小变化时更新终端字号，并重新计算 rows/cols
  useEffect(() => {
    const term = terminalRef.current;
    if (!term) return;
    term.options.fontSize = terminalFontSize;

    const fitAddon = fitAddonRef.current;
    const el = containerRef.current;
    if (!fitAddon || !el) return;
    if (el.clientWidth === 0 || el.clientHeight === 0) return;
    fitAddon.fit();
    if (!connectRequestedRef.current) return;
    void resize(sessionId, term.cols, term.rows).catch((err) => {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes('会话未连接') || message.includes('会话已断开')) return;
      console.error('[ui] resize failed', sessionId, err);
    });
  }, [terminalFontSize, sessionId]);

  return <div ref={containerRef} className="h-full w-full" />;
};
