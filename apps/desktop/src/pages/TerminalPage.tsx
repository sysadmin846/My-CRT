import React, { useEffect, useRef, useState } from 'react';
import { DatabaseView } from '../components/DatabaseView';
import { FilePanel } from '../components/FilePanel';
import { SettingsModal } from '../components/SettingsModal';
import { SessionTree } from '../components/SessionTree';
import { TabBar } from '../components/TabBar';
import { XTermView } from '../components/XTermView';
import { useSessionsStore } from '../state/sessions.store';
import { useSettingsStore } from '../state/settings.store';
import { Settings } from 'lucide-react';

export const TerminalPage: React.FC = () => {
  const loadSessions = useSessionsStore((s) => s.loadSessions);
  const tabs = useSessionsStore((s) => s.tabs);
  const activeTabId = useSessionsStore((s) => s.activeTabId);
  const getSessionById = useSessionsStore((s) => s.getSessionById);
  const toggleTheme = useSettingsStore((s) => s.toggleTheme);
  const theme = useSettingsStore((s) => s.theme);
  const [filePanelHeight, setFilePanelHeight] = useState(260);
  const dragRef = useRef<{ startY: number; startHeight: number } | null>(null);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);

  const activeSession = activeTabId ? getSessionById(activeTabId) : undefined;
  const showFilePanel = Boolean(activeTabId && activeSession?.connectionType === 'linux_host');

  useEffect(() => {
    loadSessions();
  }, [loadSessions]);

  useEffect(() => {
    window.dispatchEvent(new Event('resize'));
  }, [activeTabId, showFilePanel]);

  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const delta = drag.startY - e.clientY;
      const next = Math.max(160, Math.min(520, drag.startHeight + delta));
      setFilePanelHeight(next);
      window.dispatchEvent(new Event('resize'));
    };

    const onMouseUp = () => {
      if (!dragRef.current) return;
      dragRef.current = null;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, []);

  return (
    <div
      className="h-screen w-full flex overflow-hidden"
      style={{
        backgroundColor: 'var(--app-bg)',
        color: 'var(--text-primary)',
      }}
    >
      {/* 左侧：会话树 */}
      <aside
        className="w-72 flex flex-col"
        style={{
          backgroundColor: 'var(--sidebar-bg)',
          borderRight: '1px solid var(--border-secondary)',
        }}
      >
        <div
          className="h-10 px-4 flex items-center justify-between"
          style={{ borderBottom: '1px solid var(--border-secondary)' }}
        >
          <div className="text-xs font-extrabold uppercase tracking-widest" style={{ color: 'var(--text-muted)' }}>
            Sessions
          </div>
          <div className="flex items-center gap-2">
            <button
              className="p-1.5 rounded hover:bg-white/5"
              style={{ color: 'var(--text-secondary)', border: '1px solid var(--border-secondary)' }}
              onClick={() => setIsSettingsOpen(true)}
              title="设置"
            >
              <Settings size={16} />
            </button>
            <button
              className="text-xs px-2 py-1 rounded"
              style={{ backgroundColor: 'var(--tab-bg)', color: 'var(--text-secondary)' }}
              onClick={toggleTheme}
              title={theme === 'dark' ? '切换到浅色' : '切换到深色'}
            >
              {theme === 'dark' ? '浅色' : '深色'}
            </button>
          </div>
        </div>
        <div className="flex-1 overflow-auto p-3">
          <SessionTree />
        </div>
      </aside>

      {/* 右侧：终端区 */}
      <main className="flex-1 flex flex-col min-w-0">
        <TabBar />
        <div className="flex-1 flex flex-col min-h-0" style={{ backgroundColor: 'var(--terminal-bg)' }}>
          <div className="flex-1 relative min-h-0">
            {tabs.length === 0 ? (
              <div className="h-full w-full flex items-center justify-center" style={{ color: 'var(--text-muted)' }}>
                请选择或新建一个会话
              </div>
            ) : (
              tabs.map((id) => (
                <div
                  key={id}
                  style={{
                    display: id === activeTabId ? 'flex' : 'none',
                    position: 'absolute',
                    inset: 0,
                  }}
                >
                  {(() => {
                    const session = getSessionById(id);
                    const isDbSession = session?.connectionType === 'db_mysql' || session?.connectionType === 'db_postgres';
                    if (isDbSession) return <DatabaseView sessionId={id} />;
                    return (
                      <XTermView
                        sessionId={id}
                        active={id === activeTabId}
                        highlightEnabled={session?.highlightEnabled}
                        terminalForegroundOverrideEnabled={session?.terminalForegroundOverrideEnabled}
                      />
                    );
                  })()}
                </div>
              ))
            )}
          </div>

          {showFilePanel && activeTabId && (
            <>
              <div
                className="h-2 cursor-row-resize"
                style={{ backgroundColor: 'rgba(0,0,0,0.25)', borderTop: '1px solid var(--border-secondary)' }}
                onMouseDown={(e) => {
                  dragRef.current = { startY: e.clientY, startHeight: filePanelHeight };
                  document.body.style.cursor = 'row-resize';
                  document.body.style.userSelect = 'none';
                }}
                title="拖拽调整文件面板高度"
              />
              <div style={{ height: filePanelHeight }} className="min-h-0">
                <FilePanel sessionId={activeTabId} />
              </div>
            </>
          )}
        </div>
      </main>

      <SettingsModal open={isSettingsOpen} onClose={() => setIsSettingsOpen(false)} />
    </div>
  );
};
