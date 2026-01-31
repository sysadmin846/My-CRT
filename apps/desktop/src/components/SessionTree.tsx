import React, { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Folder, Pencil, Plus, Trash2, Server, X, Eye, EyeOff, Search } from 'lucide-react';
import { useSessionsStore } from '../state/sessions.store';
import { useSettingsStore } from '../state/settings.store';
import type { ConnectionType, Protocol, SessionInfo } from '../types/core';

const COLLAPSED_FOLDERS_KEY = 'my-mobax:collapsedFolders';

type DraftSession = {
  id?: string;
  name: string;
  host: string;
  port: number;
  username: string;
  folderId: string;
  password: string;
  protocol: Protocol;
  connectionType: ConnectionType;
  dbName: string;
  highlightEnabled: boolean;
  terminalForegroundOverrideEnabled: boolean;
};

const defaultDraft: DraftSession = {
  name: '',
  host: '',
  port: 22,
  username: 'root',
  folderId: '',
  password: '',
  protocol: 'ssh',
  connectionType: 'linux_host',
  dbName: '',
  highlightEnabled: false,
  terminalForegroundOverrideEnabled: true,
};

type FolderNode = {
  key: string; // 例如：生产/华东
  name: string; // 例如：华东
  children: Map<string, FolderNode>;
  sessions: SessionInfo[];
};

const normalizeFolderId = (raw?: string | null): string | null => {
  if (!raw) return null;
  const normalized = raw
    .replace(/\\/g, '/')
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)
    .join('/');
  return normalized.length > 0 ? normalized : null;
};

const buildFolderTree = (sessions: SessionInfo[]): FolderNode => {
  const root: FolderNode = { key: '', name: '', children: new Map(), sessions: [] };

  for (const session of sessions) {
    const folderId = normalizeFolderId(session.folderId);
    if (!folderId) {
      root.sessions.push(session);
      continue;
    }

    const parts = folderId.split('/');
    let current = root;
    let currentKey = '';
    for (const part of parts) {
      currentKey = currentKey ? `${currentKey}/${part}` : part;
      let child = current.children.get(part);
      if (!child) {
        child = { key: currentKey, name: part, children: new Map(), sessions: [] };
        current.children.set(part, child);
      }
      current = child;
    }
    current.sessions.push(session);
  }

  return root;
};

const countSessionsInFolder = (node: FolderNode): number => {
  let count = node.sessions.length;
  for (const child of node.children.values()) {
    count += countSessionsInFolder(child);
  }
  return count;
};

export const SessionTree: React.FC = () => {
  const sessions = useSessionsStore((s) => s.sessions);
  const error = useSessionsStore((s) => s.error);
  const openTab = useSessionsStore((s) => s.openTab);
  const upsertSession = useSessionsStore((s) => s.upsertSession);
  const deleteSession = useSessionsStore((s) => s.deleteSession);

  const folderColors = useSettingsStore((s) => s.folderColors);
  const setFolderColor = useSettingsStore((s) => s.setFolderColor);
  const clearFolderColor = useSettingsStore((s) => s.clearFolderColor);

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [draft, setDraft] = useState<DraftSession>(defaultDraft);
  const [saving, setSaving] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem(COLLAPSED_FOLDERS_KEY);
      if (!raw) return new Set();
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return new Set();
      const keys = parsed
        .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        .map((s) => s.trim());
      return new Set(keys);
    } catch {
      return new Set();
    }
  });
  const [folderColorEnabled, setFolderColorEnabled] = useState(false);
  const [draftFolderColor, setDraftFolderColor] = useState('#22d3ee');
  const [folderColorTouched, setFolderColorTouched] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  const tree = useMemo(() => buildFolderTree(sessions), [sessions]);
  const searchTokens = useMemo(() => {
    const trimmed = searchQuery.trim().toLowerCase();
    if (!trimmed) return [];
    return trimmed.split(/\s+/).filter(Boolean);
  }, [searchQuery]);

  const isSearching = searchTokens.length > 0;
  const searchedSessions = useMemo(() => {
    if (!isSearching) return [];
    const matches = sessions.filter((session) => {
      const folderKey = normalizeFolderId(session.folderId) ?? '';
      const haystack = `${session.name} ${session.username} ${session.host} ${session.port} ${folderKey}`.toLowerCase();
      return searchTokens.every((t) => haystack.includes(t));
    });
    matches.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    return matches;
  }, [isSearching, searchTokens, sessions]);

  const isDbDraft = draft.connectionType === 'db_mysql' || draft.connectionType === 'db_postgres';

  useEffect(() => {
    try {
      if (collapsedFolders.size === 0) {
        localStorage.removeItem(COLLAPSED_FOLDERS_KEY);
        return;
      }
      localStorage.setItem(COLLAPSED_FOLDERS_KEY, JSON.stringify([...collapsedFolders]));
    } catch {
      // ignore
    }
  }, [collapsedFolders]);

  const openCreate = () => {
    setDraft(defaultDraft);
    setShowPassword(false);
    setFolderColorEnabled(false);
    setDraftFolderColor('#22d3ee');
    setFolderColorTouched(false);
    setIsModalOpen(true);
  };

  const openEdit = (session: SessionInfo) => {
    const folderKey = normalizeFolderId(session.folderId);
    const existingFolderColor = folderKey ? folderColors[folderKey] : undefined;
    setDraft({
      id: session.id,
      name: session.name,
      host: session.host,
      port: session.port,
      username: session.username,
      folderId: folderKey ?? '',
      password: '',
      protocol: session.protocol,
      connectionType: session.connectionType ?? 'linux_host',
      dbName: session.dbName ?? '',
      highlightEnabled: session.highlightEnabled ?? false,
      terminalForegroundOverrideEnabled: session.terminalForegroundOverrideEnabled ?? true,
    });
    setShowPassword(false);
    setFolderColorEnabled(Boolean(existingFolderColor));
    setDraftFolderColor(existingFolderColor ?? '#22d3ee');
    setFolderColorTouched(false);
    setIsModalOpen(true);
  };

  const onClickSession = (session: SessionInfo) => {
    openTab(session.id);
  };

  const onDeleteSession = async (session: SessionInfo) => {
    if (!window.confirm(`确定要删除会话 "${session.name}" 吗？`)) return;
    try {
      console.warn('[ui] delete_session', session.id);
      await deleteSession(session.id);
    } catch (e) {
      console.error('[ui] delete_session failed', e);
      const message = e instanceof Error ? e.message : String(e);
      window.alert(`删除失败：${message}`);
    }
  };

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.name.trim() || !draft.host.trim()) return;

    setSaving(true);
    try {
      const folderKey = normalizeFolderId(draft.folderId);
      const isDbType = draft.connectionType === 'db_mysql' || draft.connectionType === 'db_postgres';
      const dbName = isDbType ? draft.dbName.trim() : '';
      const sessionsAfter = await upsertSession({
        id: draft.id,
        name: draft.name.trim(),
        host: draft.host.trim(),
        port: draft.port,
        username: draft.username.trim() || 'root',
        protocol: draft.protocol,
        folderId: folderKey ?? undefined,
        connectionType: draft.connectionType,
        dbName: dbName.length > 0 ? dbName : undefined,
        highlightEnabled: draft.highlightEnabled,
        terminalForegroundOverrideEnabled: draft.terminalForegroundOverrideEnabled,
        password: draft.password || undefined,
      });

      if (folderColorTouched && folderKey) {
        if (folderColorEnabled) setFolderColor(folderKey, draftFolderColor);
        else clearFolderColor(folderKey);
      }

      const targetId =
        draft.id ??
        sessionsAfter.find((s) => s.name === draft.name.trim() && s.host === draft.host.trim())?.id;
      if (targetId) openTab(targetId);
      setIsModalOpen(false);
    } finally {
      setSaving(false);
    }
  };

  const toggleFolder = (folderKey: string) => {
    setCollapsedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(folderKey)) next.delete(folderKey);
      else next.add(folderKey);
      return next;
    });
  };

  const renderSessions = (items: SessionInfo[], depth: number) => {
    const sorted = [...items].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    return sorted.map((session) => (
      <div
        key={session.id}
        className="group flex items-center p-2 rounded-md cursor-pointer transition-all"
        style={{ color: 'var(--text-secondary)', paddingLeft: 8 + depth * 14 }}
        onMouseEnter={(e) => {
          e.currentTarget.style.backgroundColor = 'var(--session-item-hover)';
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.backgroundColor = 'transparent';
        }}
        onClick={() => onClickSession(session)}
      >
        <Server size={14} className="mr-3 opacity-70" />
        <div className="flex flex-col overflow-hidden flex-1">
          <span className="text-xs font-semibold truncate">{session.name}</span>
          <span className="text-[10px] font-mono opacity-60 truncate">
            {session.username}@{session.host}:{session.port}
          </span>
        </div>
        <button
          className="opacity-0 group-hover:opacity-100 p-1 rounded"
          style={{ color: 'var(--text-secondary)' }}
          onClick={(e) => {
            e.stopPropagation();
            openEdit(session);
          }}
          title="编辑会话"
        >
          <Pencil size={14} />
        </button>
        <button
          className="opacity-0 group-hover:opacity-100 p-1 rounded"
          style={{ color: 'var(--accent-red)' }}
          onClick={(e) => {
            e.stopPropagation();
            void onDeleteSession(session);
          }}
          title="删除会话"
        >
          <Trash2 size={14} />
        </button>
      </div>
    ));
  };

  const renderSearchResults = (items: SessionInfo[]) => {
    return items.map((session) => {
      const folderKey = normalizeFolderId(session.folderId);
      return (
        <div
          key={session.id}
          className="group flex items-center p-2 rounded-md cursor-pointer transition-all"
          style={{ color: 'var(--text-secondary)' }}
          onMouseEnter={(e) => {
            e.currentTarget.style.backgroundColor = 'var(--session-item-hover)';
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.backgroundColor = 'transparent';
          }}
          onClick={() => onClickSession(session)}
        >
          <Server size={14} className="mr-3 opacity-70" />
          <div className="flex flex-col overflow-hidden flex-1">
            <span className="text-xs font-semibold truncate">{session.name}</span>
            <span className="text-[10px] font-mono opacity-60 truncate">
              {session.username}@{session.host}:{session.port}
            </span>
            <span className="text-[10px] font-mono opacity-50 truncate">
              {folderKey ? `文件夹：${folderKey}` : '未分类'}
            </span>
          </div>
          <button
            className="opacity-0 group-hover:opacity-100 p-1 rounded"
            style={{ color: 'var(--text-secondary)' }}
            onClick={(e) => {
              e.stopPropagation();
              openEdit(session);
            }}
            title="编辑会话"
          >
            <Pencil size={14} />
          </button>
          <button
            className="opacity-0 group-hover:opacity-100 p-1 rounded"
            style={{ color: 'var(--accent-red)' }}
            onClick={(e) => {
              e.stopPropagation();
              void onDeleteSession(session);
            }}
            title="删除会话"
          >
            <Trash2 size={14} />
          </button>
        </div>
      );
    });
  };

  const renderFolder = (node: FolderNode, depth: number): React.ReactNode => {
    const childFolders = [...node.children.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    const collapsed = collapsedFolders.has(node.key);
    const totalSessions = countSessionsInFolder(node);
    const folderColor = folderColors[node.key];

    return (
      <div key={node.key}>
        <div
          className="group flex items-center p-2 rounded-md cursor-pointer transition-all select-none"
          style={{ color: 'var(--text-secondary)', paddingLeft: 8 + depth * 14 }}
          onMouseEnter={(e) => {
            e.currentTarget.style.backgroundColor = 'var(--session-item-hover)';
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.backgroundColor = 'transparent';
          }}
          onClick={() => toggleFolder(node.key)}
          title={node.key}
        >
          {collapsed ? <ChevronRight size={14} className="mr-1 opacity-70" /> : <ChevronDown size={14} className="mr-1 opacity-70" />}
          {folderColor ? (
            <Folder size={14} className="mr-2" style={{ stroke: folderColor, fill: folderColor }} />
          ) : (
            <Folder size={14} className="mr-2 opacity-70" />
          )}
          <div className="flex-1 overflow-hidden">
            <span className="text-xs font-semibold truncate">{node.name}</span>
          </div>
          <div className="opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto flex items-center gap-2">
            <input
              type="color"
              value={folderColor ?? '#22d3ee'}
              title="设置文件夹颜色"
              className="h-5 w-6 p-0 border-0 bg-transparent cursor-pointer"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => setFolderColor(node.key, e.target.value)}
            />
            <button
              className="p-1 rounded disabled:opacity-30"
              style={{ color: 'var(--text-muted)' }}
              title="清除颜色"
              disabled={!folderColor}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                clearFolderColor(node.key);
              }}
            >
              <X size={14} />
            </button>
          </div>
          {totalSessions > 0 && (
            <div className="text-[10px] font-mono opacity-50">
              {totalSessions}
            </div>
          )}
        </div>

        {!collapsed && (
          <div className="space-y-1">
            {childFolders.map((child) => renderFolder(child, depth + 1))}
            {renderSessions(node.sessions, depth + 1)}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-2">
      {error && (
        <div
          className="p-2 rounded text-xs"
          style={{
            backgroundColor: 'rgba(239, 68, 68, 0.12)',
            border: '1px solid rgba(239, 68, 68, 0.35)',
            color: 'var(--text-secondary)',
          }}
        >
          {error}
        </div>
      )}
      <div className="flex items-center justify-between">
        <div className="text-[11px] font-bold" style={{ color: 'var(--text-secondary)' }}>
          会话列表
        </div>
        <button
          className="flex items-center space-x-1 px-2 py-1 rounded text-xs"
          style={{ backgroundColor: 'var(--tab-bg)', color: 'var(--text-secondary)' }}
          onClick={openCreate}
        >
          <Plus size={14} />
          <span>新建</span>
        </button>
      </div>

      <div
        className="flex items-center gap-2 px-3 py-2 rounded"
        style={{ backgroundColor: 'var(--tab-bg)', border: '1px solid var(--border-secondary)' }}
      >
        <Search size={14} className="opacity-70" />
        <input
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setSearchQuery('');
              return;
            }
            if (e.key === 'Enter' && searchedSessions.length > 0) {
              openTab(searchedSessions[0].id);
            }
          }}
          className="flex-1 bg-transparent outline-none text-sm"
          style={{ color: 'var(--text-primary)' }}
          placeholder="搜索：名称 / 主机 / 用户名 / 文件夹"
          aria-label="搜索会话"
        />
        {searchQuery.trim().length > 0 && (
          <button
            className="p-1 rounded"
            style={{ color: 'var(--text-tertiary)' }}
            onClick={() => setSearchQuery('')}
            title="清空"
            aria-label="清空搜索"
          >
            <X size={14} />
          </button>
        )}
      </div>

      {isSearching && (
        <div className="text-[10px] font-mono opacity-60" style={{ color: 'var(--text-muted)' }}>
          找到 {searchedSessions.length} 个
        </div>
      )}

      <div className="space-y-1">
        {isSearching ? (
          searchedSessions.length > 0 ? (
            renderSearchResults(searchedSessions)
          ) : (
            <div className="text-xs p-3" style={{ color: 'var(--text-muted)' }}>
              未找到匹配会话
            </div>
          )
        ) : (
          <>
            {[...tree.children.values()]
              .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
              .map((child) => renderFolder(child, 0))}
            {renderSessions(tree.sessions, 0)}

            {sessions.length === 0 && (
              <div className="text-xs p-3" style={{ color: 'var(--text-muted)' }}>
                暂无会话，点击右上角“新建”
              </div>
            )}
          </>
        )}
      </div>

      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div className="absolute inset-0 bg-black/60" onClick={() => setIsModalOpen(false)} />
          <div
            className="relative w-[520px] rounded-lg shadow-2xl overflow-hidden"
            style={{ backgroundColor: 'var(--modal-bg)', border: '1px solid var(--border-quaternary)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="px-5 py-3 flex items-center justify-between"
              style={{ backgroundColor: 'var(--modal-header-bg)', borderBottom: '1px solid var(--border-secondary)' }}
            >
              <div className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
                {draft.id ? '编辑 SSH 会话' : '新建 SSH 会话'}
              </div>
              <button
                className="text-xs px-2 py-1 rounded"
                style={{ color: 'var(--text-secondary)' }}
                onClick={() => setIsModalOpen(false)}
              >
                关闭
              </button>
            </div>

            <form className="p-6 space-y-4" onSubmit={onSubmit}>
              <div className="space-y-1">
                <label className="text-[10px] font-black uppercase tracking-widest" style={{ color: 'var(--text-muted)' }}>
                  名称
                </label>
                <input
                  className="w-full rounded px-3 py-2 text-sm outline-none"
                  style={{ backgroundColor: 'var(--modal-input-bg)', border: '1px solid var(--border-tertiary)', color: 'var(--text-primary)' }}
                  value={draft.name}
                  onChange={(e) => setDraft((p) => ({ ...p, name: e.target.value }))}
                  placeholder="例如：生产-Linux-01"
                  required
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-black uppercase tracking-widest" style={{ color: 'var(--text-muted)' }}>
                  文件夹（可选）
                </label>
                <input
                  className="w-full rounded px-3 py-2 text-sm outline-none font-mono"
                  style={{ backgroundColor: 'var(--modal-input-bg)', border: '1px solid var(--border-tertiary)', color: 'var(--text-primary)' }}
                  value={draft.folderId}
                  onChange={(e) => {
                    const nextFolderId = e.target.value;
                    setDraft((p) => ({ ...p, folderId: nextFolderId }));
                    if (folderColorTouched) return;
                    const folderKey = normalizeFolderId(nextFolderId);
                    const existingFolderColor = folderKey ? folderColors[folderKey] : undefined;
                    setFolderColorEnabled(Boolean(existingFolderColor));
                    setDraftFolderColor(existingFolderColor ?? '#22d3ee');
                  }}
                  placeholder='例如：生产/华东 或 dev'
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-black uppercase tracking-widest" style={{ color: 'var(--text-muted)' }}>
                  文件夹颜色（可选）
                </label>
                <div
                  className="flex items-center justify-between gap-3 px-3 py-2 rounded"
                  style={{
                    backgroundColor: 'var(--modal-input-bg)',
                    border: '1px solid var(--border-tertiary)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <label className="flex items-center gap-2 text-sm select-none">
                    <input
                      type="checkbox"
                      checked={folderColorEnabled}
                      disabled={!normalizeFolderId(draft.folderId)}
                      onChange={(e) => {
                        setFolderColorTouched(true);
                        setFolderColorEnabled(e.target.checked);
                      }}
                    />
                    <span>上色</span>
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      value={draftFolderColor}
                      disabled={!normalizeFolderId(draft.folderId) || !folderColorEnabled}
                      className="h-6 w-10 p-0 border-0 bg-transparent cursor-pointer disabled:cursor-not-allowed"
                      title={folderColorEnabled ? '选择颜色' : '先勾选“上色”'}
                      onChange={(e) => {
                        setFolderColorTouched(true);
                        setDraftFolderColor(e.target.value);
                      }}
                    />
                    <div className="text-[10px] font-mono opacity-60">{draftFolderColor.toLowerCase()}</div>
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2 space-y-1">
                  <label
                    className="text-[10px] font-black uppercase tracking-widest"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    主机 (IP/域名)
                  </label>
                  <input
                    className="w-full rounded px-3 py-2 text-sm outline-none font-mono"
                    style={{ backgroundColor: 'var(--modal-input-bg)', border: '1px solid var(--border-tertiary)', color: 'var(--text-primary)' }}
                    value={draft.host}
                    onChange={(e) => setDraft((p) => ({ ...p, host: e.target.value }))}
                    placeholder="192.168.1.100"
                    required
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] font-black uppercase tracking-widest" style={{ color: 'var(--text-muted)' }}>
                    端口
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    className="w-full rounded px-3 py-2 text-sm outline-none font-mono"
                    style={{ backgroundColor: 'var(--modal-input-bg)', border: '1px solid var(--border-tertiary)', color: 'var(--text-primary)' }}
                    value={draft.port}
                    onChange={(e) => setDraft((p) => ({ ...p, port: Number(e.target.value) }))}
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[10px] font-black uppercase tracking-widest" style={{ color: 'var(--text-muted)' }}>
                    类型
                  </label>
                  <select
                    className="w-full rounded px-3 py-2 text-sm outline-none"
                    style={{
                      backgroundColor: 'var(--modal-input-bg)',
                      border: '1px solid var(--border-tertiary)',
                      color: 'var(--text-primary)',
                    }}
                    value={draft.connectionType}
                    onChange={(e) => {
                      const raw = e.target.value;
                      const nextType: ConnectionType =
                        raw === 'network_device' || raw === 'linux_host' || raw === 'db_mysql' || raw === 'db_postgres'
                          ? raw
                          : 'linux_host';
                      setDraft((p) => {
                        const next: DraftSession = { ...p, connectionType: nextType };
                        if (nextType === 'db_mysql' && p.port === 22) next.port = 3306;
                        if (nextType === 'db_postgres' && p.port === 22) next.port = 5432;
                        if ((nextType === 'linux_host' || nextType === 'network_device') && (p.port === 3306 || p.port === 5432))
                          next.port = 22;
                        return next;
                      });
                    }}
                  >
                    <option value="linux_host">Linux 主机（显示文件面板）</option>
                    <option value="network_device">网络设备（不显示文件面板）</option>
                    <option value="db_mysql">数据库（MySQL）</option>
                    <option value="db_postgres">数据库（PostgreSQL）</option>
                  </select>
                </div>
                {isDbDraft ? (
                  <div className="space-y-1">
                    <label className="text-[10px] font-black uppercase tracking-widest" style={{ color: 'var(--text-muted)' }}>
                      数据库名（可选）
                    </label>
                    <input
                      className="w-full rounded px-3 py-2 text-sm outline-none font-mono"
                      style={{
                        backgroundColor: 'var(--modal-input-bg)',
                        border: '1px solid var(--border-tertiary)',
                        color: 'var(--text-primary)',
                      }}
                      value={draft.dbName}
                      onChange={(e) => setDraft((p) => ({ ...p, dbName: e.target.value }))}
                      placeholder={draft.connectionType === 'db_postgres' ? '留空默认使用用户名同名库' : '例如：mydb'}
                    />
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="space-y-1">
                      <label className="text-[10px] font-black uppercase tracking-widest" style={{ color: 'var(--text-muted)' }}>
                        关键字高亮
                      </label>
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
                          checked={draft.highlightEnabled}
                          onChange={(e) => setDraft((p) => ({ ...p, highlightEnabled: e.target.checked }))}
                        />
                        <span>启用（规则在设置中配置）</span>
                      </label>
                    </div>

                    <div className="space-y-1">
                      <label className="text-[10px] font-black uppercase tracking-widest" style={{ color: 'var(--text-muted)' }}>
                        默认文字颜色
                      </label>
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
                          checked={draft.terminalForegroundOverrideEnabled}
                          onChange={(e) => setDraft((p) => ({ ...p, terminalForegroundOverrideEnabled: e.target.checked }))}
                        />
                        <span>启用（颜色在设置中配置）</span>
                      </label>
                    </div>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[10px] font-black uppercase tracking-widest" style={{ color: 'var(--text-muted)' }}>
                    用户名
                  </label>
                  <input
                    className="w-full rounded px-3 py-2 text-sm outline-none font-mono"
                    style={{ backgroundColor: 'var(--modal-input-bg)', border: '1px solid var(--border-tertiary)', color: 'var(--text-primary)' }}
                    value={draft.username}
                    onChange={(e) => setDraft((p) => ({ ...p, username: e.target.value }))}
                    placeholder="root"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] font-black uppercase tracking-widest" style={{ color: 'var(--text-muted)' }}>
                    密码
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      className="flex-1 rounded px-3 py-2 text-sm outline-none"
                      style={{
                        backgroundColor: 'var(--modal-input-bg)',
                        border: '1px solid var(--border-tertiary)',
                        color: 'var(--text-primary)',
                      }}
                      value={draft.password}
                      onChange={(e) => setDraft((p) => ({ ...p, password: e.target.value }))}
                      placeholder={draft.id ? '留空表示不修改（保存到系统钥匙串）' : '将保存到系统钥匙串'}
                    />
                    <button
                      type="button"
                      className="px-3 py-2 text-xs rounded"
                      style={{ backgroundColor: 'var(--tab-bg)', color: 'var(--text-secondary)' }}
                      onClick={() => setShowPassword((v) => !v)}
                      title={showPassword ? '隐藏密码' : '显示密码'}
                      aria-label={showPassword ? '隐藏密码' : '显示密码'}
                    >
                      {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </div>
              </div>

              <div
                className="-mx-6 -mb-6 mt-6 p-4 flex justify-end space-x-3"
                style={{ backgroundColor: 'var(--modal-footer-bg)', borderTop: '1px solid var(--border-secondary)' }}
              >
                <button
                  type="button"
                  className="px-5 py-2 text-xs"
                  style={{ color: 'var(--text-secondary)' }}
                  onClick={() => setIsModalOpen(false)}
                  disabled={saving}
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="px-8 py-2 text-white text-xs rounded font-bold shadow-lg active:scale-95 transition-all disabled:opacity-60"
                  style={{ backgroundColor: 'var(--accent-blue)' }}
                  disabled={saving}
                >
                  {saving ? '保存中...' : draft.id ? '保存' : '保存并打开'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
