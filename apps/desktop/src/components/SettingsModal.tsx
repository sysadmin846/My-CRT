import React, { useEffect, useMemo, useState } from 'react';
import { Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { open as openDialog } from '@tauri-apps/api/dialog';
import { getVersion } from '@tauri-apps/api/app';
import { useSettingsStore } from '../state/settings.store';
import { useSessionsStore } from '../state/sessions.store';
import { isTauriRuntime, securecrtImport, securecrtScan, type SecureCrtScanResult } from '../services/coreBridge';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({ open, onClose }) => {
  const theme = useSettingsStore((s) => s.theme);
  const terminalForegroundOverride = useSettingsStore((s) => s.terminalForegroundOverride);
  const setTerminalForegroundOverride = useSettingsStore((s) => s.setTerminalForegroundOverride);
  const terminalFontSize = useSettingsStore((s) => s.terminalFontSize);
  const setTerminalFontSize = useSettingsStore((s) => s.setTerminalFontSize);
  const mergeHighlightRules = useSettingsStore((s) => s.mergeHighlightRules);
  const highlightRules = useSettingsStore((s) => s.highlightRules);
  const addHighlightRule = useSettingsStore((s) => s.addHighlightRule);
  const updateHighlightRule = useSettingsStore((s) => s.updateHighlightRule);
  const removeHighlightRule = useSettingsStore((s) => s.removeHighlightRule);
  const resetHighlightRules = useSettingsStore((s) => s.resetHighlightRules);
  const loadSessions = useSessionsStore((s) => s.loadSessions);

  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [crtScan, setCrtScan] = useState<SecureCrtScanResult | null>(null);
  const [crtSelectedKeywords, setCrtSelectedKeywords] = useState<Record<string, boolean>>({});
  const [crtBusy, setCrtBusy] = useState(false);
  const [crtMessage, setCrtMessage] = useState<string | null>(null);

  const [highlightPage, setHighlightPage] = useState(1);
  const [highlightPageSize, setHighlightPageSize] = useState(25);

  const followTerminalTheme = terminalForegroundOverride == null;
  const defaultTerminalFg = useMemo(() => (theme === 'dark' ? '#d1d5db' : '#1a1a1a'), [theme]);

  const highlightTotal = highlightRules.length;
  const highlightTotalPages = useMemo(
    () => Math.max(1, Math.ceil(highlightTotal / highlightPageSize)),
    [highlightTotal, highlightPageSize]
  );
  const highlightStart = (highlightPage - 1) * highlightPageSize;
  const highlightEnd = highlightStart + highlightPageSize;
  const pagedHighlightRules = highlightRules.slice(highlightStart, highlightEnd);

  useEffect(() => {
    setHighlightPage((p) => Math.max(1, Math.min(highlightTotalPages, p)));
  }, [highlightTotalPages]);

  useEffect(() => {
    if (!open) return;
    if (!isTauriRuntime()) {
      setAppVersion(null);
      return;
    }
    void getVersion()
      .then((v) => setAppVersion(v))
      .catch(() => setAppVersion(null));
  }, [open]);

  if (!open) return null;

  const onPickSecureCrtDir = async () => {
    if (!isTauriRuntime()) {
      window.alert('当前运行环境不支持导入（请使用 Tauri 桌面端运行）');
      return;
    }
    const picked = await openDialog({ directory: true, multiple: false });
    if (!picked) return;
    const dir = Array.isArray(picked) ? picked[0] : picked;

    setCrtBusy(true);
    setCrtMessage(null);
    try {
      const scan = await securecrtScan(dir);
      setCrtScan(scan);
      const selected: Record<string, boolean> = {};
      for (const k of scan.keywordLists) {
        selected[k.fileName] = true; // 默认全选
      }
      setCrtSelectedKeywords(selected);
      setCrtMessage(`扫描完成：SSH2 会话 ${scan.sshSessions} 个，高亮规则集 ${scan.keywordLists.length} 个`);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setCrtScan(null);
      setCrtSelectedKeywords({});
      setCrtMessage(`扫描失败：${message}`);
    } finally {
      setCrtBusy(false);
    }
  };

  const onImportSecureCrt = async () => {
    if (!crtScan) return;
    if (!isTauriRuntime()) {
      window.alert('当前运行环境不支持导入（请使用 Tauri 桌面端运行）');
      return;
    }
    const keywordFiles = Object.entries(crtSelectedKeywords)
      .filter(([, v]) => v)
      .map(([k]) => k);

    setCrtBusy(true);
    setCrtMessage(null);
    try {
      const result = await securecrtImport(crtScan.resolvedConfigDir, keywordFiles);
      const { added, skipped } = mergeHighlightRules(
        result.highlightRules.map((r) => ({
          name: r.name,
          pattern: r.pattern,
          color: r.color,
          enabled: r.enabled,
        }))
      );
      await loadSessions();

      setCrtMessage(
        `导入完成：会话新增 ${result.sessionsImported}，跳过 ${result.sessionsSkipped}，非 SSH2 跳过 ${result.sessionsSkippedNonSsh}；高亮新增 ${added}，去重跳过 ${skipped}。`
      );
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setCrtMessage(`导入失败：${message}`);
    } finally {
      setCrtBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-black/60" onClick={onClose} />
      <div
        className="relative w-[820px] max-w-[92vw] max-h-[92vh] rounded-lg shadow-2xl overflow-hidden flex flex-col"
        style={{ backgroundColor: 'var(--modal-bg)', border: '1px solid var(--border-quaternary)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="px-5 py-3 flex items-center justify-between"
          style={{ backgroundColor: 'var(--modal-header-bg)', borderBottom: '1px solid var(--border-secondary)' }}
        >
          <div className="flex items-center gap-3">
            <div className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
              设置
            </div>
            <div
              className="text-xs font-mono px-2 py-1 rounded"
              style={{
                color: 'var(--text-secondary)',
                backgroundColor: 'rgba(255,255,255,0.06)',
                border: '1px solid var(--border-secondary)',
              }}
              title="应用版本"
            >
              版本 v{appVersion ?? '0.0.3'}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              className="px-2 py-1 rounded hover:bg-white/5"
              style={{ color: 'var(--text-secondary)' }}
              onClick={onClose}
              title="关闭"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="p-6 space-y-6 flex-1 min-h-0 overflow-y-auto">
          <div className="text-[10px] font-mono" style={{ color: 'var(--text-muted)' }}>
            当前版本：v{appVersion ?? '0.0.3'}
          </div>
          {/* 终端 */}
          <section className="space-y-3">
            <div className="text-[11px] font-black uppercase tracking-widest" style={{ color: 'var(--text-muted)' }}>
              Terminal
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-4">
                <div className="space-y-2">
                  <div className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                    字体颜色（全局）
                  </div>
                  <label
                    className="flex items-center gap-2 px-3 py-2 rounded text-sm select-none"
                    style={{
                      backgroundColor: 'var(--modal-input-bg)',
                      border: '1px solid var(--border-tertiary)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={followTerminalTheme}
                      onChange={(e) => {
                        if (e.target.checked) setTerminalForegroundOverride(null);
                        else setTerminalForegroundOverride(defaultTerminalFg);
                      }}
                    />
                    <span>跟随主题默认</span>
                  </label>

                  {!followTerminalTheme && (
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        value={terminalForegroundOverride ?? defaultTerminalFg}
                        onChange={(e) => setTerminalForegroundOverride(e.target.value)}
                        className="h-9 w-10 rounded"
                        style={{ backgroundColor: 'transparent', border: '1px solid var(--border-tertiary)' }}
                        aria-label="选择终端字体颜色"
                      />
                      <input
                        className="flex-1 rounded px-3 py-2 text-sm outline-none font-mono"
                        style={{
                          backgroundColor: 'var(--modal-input-bg)',
                          border: '1px solid var(--border-tertiary)',
                          color: 'var(--text-primary)',
                        }}
                        value={terminalForegroundOverride ?? defaultTerminalFg}
                        onChange={(e) => setTerminalForegroundOverride(e.target.value)}
                        placeholder={defaultTerminalFg}
                      />
                    </div>
                  )}
                </div>

                <div className="space-y-2">
                  <div className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                    字体大小（全局）
                  </div>
                  <div
                    className="rounded px-3 py-2"
                    style={{ backgroundColor: 'var(--modal-input-bg)', border: '1px solid var(--border-tertiary)' }}
                  >
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        min={10}
                        max={24}
                        step={1}
                        value={terminalFontSize}
                        onChange={(e) => setTerminalFontSize(Number(e.target.value))}
                        className="w-full rounded px-2 py-1 text-sm outline-none font-mono"
                        style={{
                          backgroundColor: 'transparent',
                          border: '1px solid var(--border-secondary)',
                          color: 'var(--text-primary)',
                        }}
                        aria-label="终端字体大小数值"
                      />
                    </div>
                    <div className="mt-2 text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      建议范围 12–18；字体越大，终端显示的行列数会越少。
                    </div>
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                  提示
                </div>
                <div className="text-xs leading-6" style={{ color: 'var(--text-muted)' }}>
                  <div>1) 主题切换后，终端背景/字体会自动同步。</div>
                  <div>2) 关键字高亮仅对“启用高亮”的会话生效（在会话里勾选）。</div>
                </div>
              </div>
            </div>
          </section>

          {/* 高亮 */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="text-[11px] font-black uppercase tracking-widest" style={{ color: 'var(--text-muted)' }}>
                Highlight
              </div>
              <div className="flex items-center gap-2">
                <div className="text-[10px] font-mono" style={{ color: 'var(--text-muted)' }}>
                  {highlightTotal} 条 · {highlightPage}/{highlightTotalPages}
                </div>
                <select
                  className="rounded px-2 py-1 text-xs outline-none"
                  style={{
                    backgroundColor: 'var(--modal-input-bg)',
                    border: '1px solid var(--border-secondary)',
                    color: 'var(--text-primary)',
                  }}
                  value={highlightPageSize}
                  onChange={(e) => {
                    setHighlightPageSize(Number(e.target.value));
                    setHighlightPage(1);
                  }}
                  title="每页条数"
                >
                  <option value={10}>10/页</option>
                  <option value={25}>25/页</option>
                  <option value={50}>50/页</option>
                  <option value={100}>100/页</option>
                </select>
                <button
                  className="px-3 py-1.5 rounded text-xs hover:bg-white/5 disabled:opacity-60"
                  style={{ color: 'var(--text-secondary)', border: '1px solid var(--border-secondary)' }}
                  disabled={highlightPage <= 1}
                  onClick={() => setHighlightPage((p) => Math.max(1, p - 1))}
                  title="上一页"
                >
                  上一页
                </button>
                <button
                  className="px-3 py-1.5 rounded text-xs hover:bg-white/5 disabled:opacity-60"
                  style={{ color: 'var(--text-secondary)', border: '1px solid var(--border-secondary)' }}
                  disabled={highlightPage >= highlightTotalPages}
                  onClick={() => setHighlightPage((p) => Math.min(highlightTotalPages, p + 1))}
                  title="下一页"
                >
                  下一页
                </button>
                <button
                  className="px-3 py-1.5 rounded text-xs hover:bg-white/5"
                  style={{ color: 'var(--text-secondary)', border: '1px solid var(--border-secondary)' }}
                  onClick={() => {
                    resetHighlightRules();
                    setHighlightPage(1);
                  }}
                  title="恢复默认规则"
                >
                  <div className="flex items-center gap-1">
                    <RotateCcw size={14} />
                    <span>恢复默认</span>
                  </div>
                </button>
                <button
                  className="px-3 py-1.5 rounded text-xs hover:bg-white/5"
                  style={{ color: 'var(--text-secondary)', border: '1px solid var(--border-secondary)' }}
                  onClick={() => {
                    addHighlightRule();
                    const nextTotal = highlightTotal + 1;
                    setHighlightPage(Math.max(1, Math.ceil(nextTotal / highlightPageSize)));
                  }}
                  title="新增规则"
                >
                  <div className="flex items-center gap-1">
                    <Plus size={14} />
                    <span>新增规则</span>
                  </div>
                </button>
              </div>
            </div>

            <div className="rounded overflow-hidden" style={{ border: '1px solid var(--border-secondary)' }}>
              <table className="w-full text-xs">
                <thead style={{ backgroundColor: 'var(--sidebar-header-bg)', borderBottom: '1px solid var(--border-secondary)' }}>
                  <tr>
                    <th className="text-left px-3 py-2 font-black uppercase tracking-widest" style={{ color: 'var(--text-muted)' }}>
                      启用
                    </th>
                    <th className="text-left px-3 py-2 font-black uppercase tracking-widest" style={{ color: 'var(--text-muted)' }}>
                      名称
                    </th>
                    <th className="text-left px-3 py-2 font-black uppercase tracking-widest" style={{ color: 'var(--text-muted)' }}>
                      匹配（正则）
                    </th>
                    <th className="text-left px-3 py-2 font-black uppercase tracking-widest" style={{ color: 'var(--text-muted)' }}>
                      颜色
                    </th>
                    <th className="w-10" />
                  </tr>
                </thead>
                <tbody>
                  {pagedHighlightRules.map((r) => (
                    <tr key={r.id} style={{ borderBottom: '1px solid var(--border-secondary)' }}>
                      <td className="px-3 py-2">
                        <input
                          type="checkbox"
                          checked={r.enabled}
                          onChange={(e) => updateHighlightRule(r.id, { enabled: e.target.checked })}
                        />
                      </td>
                      <td className="px-3 py-2">
                        <input
                          className="w-full rounded px-2 py-1 text-xs outline-none"
                          style={{
                            backgroundColor: 'var(--modal-input-bg)',
                            border: '1px solid var(--border-tertiary)',
                            color: 'var(--text-primary)',
                          }}
                          value={r.name}
                          onChange={(e) => updateHighlightRule(r.id, { name: e.target.value })}
                        />
                      </td>
                      <td className="px-3 py-2">
                        <input
                          className="w-full rounded px-2 py-1 text-xs outline-none font-mono"
                          style={{
                            backgroundColor: 'var(--modal-input-bg)',
                            border: '1px solid var(--border-tertiary)',
                            color: 'var(--text-primary)',
                          }}
                          value={r.pattern}
                          onChange={(e) => updateHighlightRule(r.id, { pattern: e.target.value })}
                          placeholder="例如：(接口|interface)"
                        />
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-2">
                          <input
                            type="color"
                            value={r.color}
                            onChange={(e) => updateHighlightRule(r.id, { color: e.target.value })}
                            className="h-7 w-9 rounded"
                            style={{ backgroundColor: 'transparent', border: '1px solid var(--border-tertiary)' }}
                            aria-label="选择高亮颜色"
                          />
                          <span className="font-mono" style={{ color: 'var(--text-secondary)' }}>
                            {r.color}
                          </span>
                        </div>
                      </td>
                      <td className="px-2 py-2">
                        <button
                          className="p-1.5 rounded hover:bg-white/5"
                          style={{ color: 'var(--text-tertiary)' }}
                          onClick={() => removeHighlightRule(r.id)}
                          title="删除规则"
                        >
                          <Trash2 size={14} />
                        </button>
                      </td>
                    </tr>
                  ))}
                  {highlightTotal === 0 && (
                    <tr>
                      <td colSpan={5} className="px-3 py-6 text-center" style={{ color: 'var(--text-muted)' }}>
                        暂无规则
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
              规则会把匹配到的关键字着色显示；例如“接口 / 断开连接”会按你配置的颜色高亮。
            </div>
          </section>

          {/* SecureCRT 导入 */}
          <section className="space-y-3">
            <div className="text-[11px] font-black uppercase tracking-widest" style={{ color: 'var(--text-muted)' }}>
              SecureCRT Import
            </div>

            <div className="text-xs leading-6" style={{ color: 'var(--text-muted)' }}>
              <div>1) 仅导入 SSH2 会话；密码不会导入（导入后首次连接再输入，会保存到系统钥匙串）。</div>
              <div>2) 会话默认按“网络设备”导入，并默认开启关键字高亮。</div>
              <div>3) 高亮规则默认全选导入，且与现有规则做合并去重。</div>
            </div>

            <div className="flex items-center gap-2">
              <button
                className="px-3 py-2 text-xs rounded hover:bg-white/5 disabled:opacity-60"
                style={{ color: 'var(--text-secondary)', border: '1px solid var(--border-secondary)' }}
                onClick={() => void onPickSecureCrtDir()}
                disabled={crtBusy}
                title="选择 SecureCRT 的 Config 目录（或包含 Config 的目录）"
              >
                选择目录并扫描
              </button>
              <button
                className="px-3 py-2 text-xs rounded hover:bg-white/5 disabled:opacity-60"
                style={{ color: 'var(--accent-emerald)', border: '1px solid var(--border-secondary)' }}
                onClick={() => void onImportSecureCrt()}
                disabled={crtBusy || !crtScan}
                title="开始导入会话与高亮规则"
              >
                {crtBusy ? '处理中...' : '开始导入'}
              </button>
            </div>

            {crtScan && (
              <div
                className="rounded p-3 space-y-2"
                style={{ backgroundColor: 'var(--modal-input-bg)', border: '1px solid var(--border-tertiary)' }}
              >
                <div className="text-[10px] font-mono break-all" style={{ color: 'var(--text-secondary)' }}>
                  Config: {crtScan.resolvedConfigDir}
                </div>
                <div className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  扫描到会话：{crtScan.sshSessions} 个 SSH2（共 {crtScan.sessionsTotal} 个 ini）
                </div>

                <div className="text-[10px] font-black uppercase tracking-widest" style={{ color: 'var(--text-muted)' }}>
                  Keywords
                </div>
                <div className="max-h-40 overflow-auto rounded" style={{ border: '1px solid var(--border-secondary)' }}>
                  {crtScan.keywordLists.map((k) => (
                    <label
                      key={k.fileName}
                      className="flex items-start gap-2 px-3 py-2 text-xs select-none"
                      style={{ borderBottom: '1px solid var(--border-secondary)', color: 'var(--text-primary)' }}
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(crtSelectedKeywords[k.fileName])}
                        onChange={(e) =>
                          setCrtSelectedKeywords((prev) => ({
                            ...prev,
                            [k.fileName]: e.target.checked,
                          }))
                        }
                      />
                      <div className="min-w-0">
                        <div className="font-mono truncate" style={{ color: 'var(--text-primary)' }} title={k.fileName}>
                          {k.fileName}
                        </div>
                        <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          {k.listName} · {k.ruleCount} 条 · {k.matchCase ? '区分大小写' : '不区分大小写'}
                        </div>
                      </div>
                    </label>
                  ))}
                  {crtScan.keywordLists.length === 0 && (
                    <div className="px-3 py-3 text-xs" style={{ color: 'var(--text-muted)' }}>
                      未发现 keywords 规则文件
                    </div>
                  )}
                </div>
              </div>
            )}

            {crtMessage && (
              <div className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                {crtMessage}
              </div>
            )}
          </section>
        </div>

        <div
          className="px-5 py-3 flex justify-end"
          style={{ backgroundColor: 'var(--modal-footer-bg)', borderTop: '1px solid var(--border-secondary)' }}
        >
          <button
            className="px-5 py-2 text-xs rounded hover:bg-white/5"
            style={{ color: 'var(--text-secondary)', border: '1px solid var(--border-secondary)' }}
            onClick={onClose}
          >
            关闭
          </button>
        </div>
      </div>
    </div>
  );
};
