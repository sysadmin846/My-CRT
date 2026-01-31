import React from 'react';
import { X } from 'lucide-react';
import { useSessionsStore } from '../state/sessions.store';

export const TabBar: React.FC = () => {
  const tabs = useSessionsStore((s) => s.tabs);
  const activeTabId = useSessionsStore((s) => s.activeTabId);
  const setActiveTabId = useSessionsStore((s) => s.setActiveTabId);
  const closeTab = useSessionsStore((s) => s.closeTab);
  const getSessionById = useSessionsStore((s) => s.getSessionById);

  return (
    <div
      className="h-10 flex items-end px-2 gap-1"
      style={{
        backgroundColor: 'var(--tab-bar-bg)',
        borderBottom: '1px solid var(--border-secondary)',
      }}
    >
      {tabs.map((id) => {
        const session = getSessionById(id);
        const isActive = id === activeTabId;

        return (
          <div
            key={id}
            onClick={() => setActiveTabId(id)}
            className="group relative flex items-center h-8 px-4 min-w-[160px] max-w-[260px] text-[11px] cursor-pointer rounded-t-lg transition-all"
            style={{
              backgroundColor: isActive ? 'var(--tab-active-bg)' : 'var(--tab-bg)',
              color: isActive ? 'var(--accent-blue)' : 'var(--text-secondary)',
              ...(isActive && { boxShadow: '0 -2px 15px rgba(0,0,0,0.1)' }),
            }}
          >
            {isActive && (
              <div
                className="absolute top-0 left-0 right-0 h-[2.5px] shadow-[0_0_10px_#3b82f6]"
                style={{ backgroundColor: 'var(--accent-blue)' }}
              />
            )}

            <span className="truncate flex-1 font-medium">{session ? session.name : id}</span>

            <button
              className="ml-2 opacity-0 group-hover:opacity-100 rounded p-0.5 transition-all"
              style={{ color: 'var(--text-tertiary)' }}
              onClick={(e) => {
                e.stopPropagation();
                void closeTab(id);
              }}
              title="关闭"
            >
              <X size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
};

