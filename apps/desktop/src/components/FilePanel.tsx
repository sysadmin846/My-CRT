import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, File, Folder, RefreshCw, Trash2, Upload } from 'lucide-react';
import { confirm as confirmDialog, open, save } from '@tauri-apps/api/dialog';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type { RemoteFileEntry } from '../types/core';
import {
  isTauriRuntime,
  onCoreEvent,
  sftpDelete,
  sftpDownload,
  sftpListDir,
  sftpRealpath,
  sftpUpload,
} from '../services/coreBridge';

interface FilePanelProps {
  sessionId: string;
}

type SftpProgressPayload = {
  sessionId: string;
  direction: 'upload' | 'download';
  localPath: string;
  remotePath: string;
  transferred: number;
  total: number | null;
  done: boolean;
  ok: boolean;
  message?: string | null;
};

const joinRemotePath = (dir: string, name: string): string => {
  if (!dir || dir === '/') return `/${name}`;
  return `${dir.replace(/\/+$/, '')}/${name}`;
};

const parentRemotePath = (dir: string): string => {
  const trimmed = (dir || '/').replace(/\/+$/, '') || '/';
  if (trimmed === '/' || !trimmed.includes('/')) return '/';
  const parent = trimmed.split('/').slice(0, -1).join('/');
  return parent.length === 0 ? '/' : parent;
};

const basename = (p: string): string => {
  const parts = p.split(/[/\\]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : '';
};

export const FilePanel: React.FC<FilePanelProps> = ({ sessionId }) => {
  const [currentPath, setCurrentPath] = useState('/');
  const [files, setFiles] = useState<RemoteFileEntry[]>([]);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [transfer, setTransfer] = useState<SftpProgressPayload | null>(null);
  const errorTimerRef = useRef<number | null>(null);
  const pendingDownloadRef = useRef<{ remotePath: string; localPath: string } | null>(null);

  const clearErrorTimer = useCallback(() => {
    if (errorTimerRef.current != null) {
      window.clearTimeout(errorTimerRef.current);
      errorTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearErrorTimer();
    };
  }, [clearErrorTimer]);

  const selected = useMemo(() => files.find((f) => f.path === selectedPath) ?? null, [files, selectedPath]);

  const refresh = useCallback(
    async (path?: string) => {
      const targetPath = path ?? currentPath;
      setLoading(true);
      setError(null);
      try {
        const list = await sftpListDir(sessionId, targetPath);
        const withParent =
          targetPath !== '/'
            ? [
                {
                  name: '..',
                  path: parentRemotePath(targetPath),
                  isDir: true,
                  size: null,
                  mtime: null,
                  perm: null,
                },
                ...list,
              ]
            : list;
        setFiles(withParent);
        setConnected(true);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        setFiles([]);
      } finally {
        setLoading(false);
      }
    },
    [currentPath, sessionId]
  );

  useEffect(() => {
    setSelectedPath(null);
    setError(null);
    setFiles([]);
    setLoading(false);
    setConnected(false);
    setCurrentPath('/');
    setTransfer(null);
    pendingDownloadRef.current = null;
    clearErrorTimer();
  }, [clearErrorTimer, sessionId]);

  const startDownload = useCallback(
    async (remotePath: string, localPath: string) => {
      setLoading(true);
      setError(null);
      clearErrorTimer();
      try {
        await sftpDownload(sessionId, remotePath, localPath);
      } catch (e) {
        const raw = e instanceof Error ? e.message : String(e);

        // 下载过程中断线：排队等重连后自动再试一次（体验上比直接失败更友好）
        if (raw.includes('会话未连接') || raw.includes('会话已断开')) {
          pendingDownloadRef.current = { remotePath, localPath };
          setTransfer({
            sessionId,
            direction: 'download',
            localPath,
            remotePath,
            transferred: 0,
            total: null,
            done: false,
            ok: true,
          });
          return;
        }

        errorTimerRef.current = window.setTimeout(() => {
          setError(raw);
        }, 350);
      } finally {
        setLoading(false);
      }
    },
    [clearErrorTimer, sessionId]
  );

  useEffect(() => {
    const unlistenPromise = onCoreEvent((event) => {
      if (event.sessionId !== sessionId) return;
      if (event.type !== 'terminal:status') return;
      if (event.status === 'connected') {
        setConnected(true);
        void (async () => {
          try {
            const home = await sftpRealpath(sessionId, '.');
            const resolved = home && home.startsWith('/') ? home : '/';
            setCurrentPath(resolved);
            await refresh(resolved);
          } catch {
            setCurrentPath('/');
            await refresh('/');
          } finally {
            const pending = pendingDownloadRef.current;
            if (pending) {
              pendingDownloadRef.current = null;
              await startDownload(pending.remotePath, pending.localPath);
            }
          }
        })();
      } else if (event.status === 'connecting') {
        setConnected(false);
      } else {
        setConnected(false);
      }
    });
    return () => {
      void unlistenPromise.then((fn) => fn());
    };
  }, [refresh, sessionId, startDownload]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: UnlistenFn | null = null;

    void listen<SftpProgressPayload>('sftp://progress', (event) => {
      if (event.payload.sessionId !== sessionId) return;
      setTransfer(event.payload);
    }).then((fn) => {
      unlisten = fn;
    });

    return () => {
      unlisten?.();
    };
  }, [sessionId]);

  const uploadPaths = useCallback(
    async (localPaths: string[]) => {
      if (localPaths.length === 0) return;
      if (!connected) {
        setError('请先连接会话后再上传');
        return;
      }
      setLoading(true);
      setError(null);
      clearErrorTimer();
      try {
        for (const localPath of localPaths) {
          const name = basename(localPath);
          if (!name) continue;
          const remotePath = joinRemotePath(currentPath, name);
          // 先进入传输态，避免 SFTP 初始化/握手期间 UI “没反应”的卡顿感
          setTransfer({
            sessionId,
            direction: 'upload',
            localPath,
            remotePath,
            transferred: 0,
            total: null,
            done: false,
            ok: true,
          });
          await sftpUpload(sessionId, localPath, remotePath);
        }
        await refresh(currentPath);
      } catch (e) {
        const raw = e instanceof Error ? e.message : String(e);
        const lowered = raw.toLowerCase();
        errorTimerRef.current = window.setTimeout(() => {
          if (currentPath === '/' && lowered.includes('permission denied')) {
            setError(`${raw}（当前目录是 /，通常无写权限；请切换到 /home/... 或 /tmp 再上传）`);
          } else {
            setError(raw);
          }
        }, 350);
      } finally {
        setLoading(false);
      }
    },
    [clearErrorTimer, connected, currentPath, refresh, sessionId]
  );

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: UnlistenFn | null = null;

    void listen<string[]>('tauri://file-drop', (event) => {
      void uploadPaths(event.payload);
    }).then((fn) => {
      unlisten = fn;
    });

    return () => {
      unlisten?.();
    };
  }, [uploadPaths]);

  const onSelectEntry = (file: RemoteFileEntry) => {
    setSelectedPath(file.path);
  };

  const onOpenEntry = async (file: RemoteFileEntry) => {
    if (!file.isDir) return;
    setSelectedPath(null);
    setCurrentPath(file.path);
    await refresh(file.path);
  };

  const onUpload = async () => {
    if (!isTauriRuntime()) {
      window.alert('当前运行环境不支持文件上传（请使用 Tauri 桌面端运行）');
      return;
    }
    const picked = await open({ multiple: true });
    if (!picked) return;
    const localPaths = Array.isArray(picked) ? picked : [picked];
    await uploadPaths(localPaths);
  };

  const onDownload = async () => {
    if (!selected || selected.isDir) return;
    if (!isTauriRuntime()) {
      window.alert('当前运行环境不支持文件下载（请使用 Tauri 桌面端运行）');
      return;
    }
    const defaultName = selected.name || 'download.bin';
    const localPath = await save({ defaultPath: defaultName });
    if (!localPath) return;

    // 保存路径选择完毕后，再次检查连接状态：避免“点下载→弹保存框→断线重连→立刻下载失败”的体验
    if (!connected) {
      pendingDownloadRef.current = { remotePath: selected.path, localPath };
      setTransfer({
        sessionId,
        direction: 'download',
        localPath,
        remotePath: selected.path,
        transferred: 0,
        total: null,
        done: false,
        ok: true,
      });
      setError(null);
      return;
    }

    await startDownload(selected.path, localPath);
  };

  const onDelete = async () => {
    if (!selected) return;
    if (!connected) return;
    if (selected.name === '..') return;
    if (!isTauriRuntime()) {
      window.alert('当前运行环境不支持文件删除（请使用 Tauri 桌面端运行）');
      return;
    }

    const kind = selected.isDir ? '文件夹' : '文件';
    const message = selected.isDir
      ? `确定删除${kind} “${selected.name}” 吗？\n\n注意：SFTP 删除文件夹需要为空目录（否则会失败）。`
      : `确定删除${kind} “${selected.name}” 吗？\n\n此操作不可撤销。`;

    const ok = await confirmDialog(message);
    if (!ok) return;

    setLoading(true);
    setError(null);
    clearErrorTimer();
    try {
      await sftpDelete(sessionId, selected.path, selected.isDir);
      setSelectedPath(null);
      await refresh(currentPath);
    } catch (e) {
      const raw = e instanceof Error ? e.message : String(e);
      errorTimerRef.current = window.setTimeout(() => {
        setError(raw);
      }, 350);
    } finally {
      setLoading(false);
    }
  };

  const formatSize = (bytes?: number | null): string => {
    if (bytes == null) return '-';
    if (bytes < 1024) return `${bytes} B`;
    const kb = bytes / 1024;
    if (kb < 1024) return `${kb.toFixed(1)} KB`;
    const mb = kb / 1024;
    if (mb < 1024) return `${mb.toFixed(1)} MB`;
    const gb = mb / 1024;
    return `${gb.toFixed(1)} GB`;
  };

  const formatTime = (mtime?: number | null): string => {
    if (!mtime) return '-';
    const d = new Date(mtime * 1000);
    return d.toLocaleString('zh-CN', { hour12: false });
  };

  const transferPercent = useMemo(() => {
    if (!transfer) return null;
    if (transfer.total != null && transfer.total > 0) {
      const p = (transfer.transferred / transfer.total) * 100;
      const clamped = Math.max(0, Math.min(100, Math.floor(p)));
      // 避免在“真正完成(done)”之前就展示 100%（体验上会误以为已完成）
      if (!transfer.done && clamped >= 100) return 99;
      if (!transfer.done && clamped >= 99) return 99;
      return clamped;
    }
    if (transfer.done) return 100;
    return null;
  }, [transfer]);

  const transferStatusText = useMemo(() => {
    if (!transfer) return '';
    if (transfer.done) return transfer.ok ? '完成' : '失败';
    if (transfer.total != null && transfer.total > 0 && transfer.transferred >= transfer.total) return '确认中';
    return '传输中';
  }, [transfer]);

  const transferTitle = useMemo(() => {
    if (!transfer) return '';
    const name = transfer.direction === 'upload' ? basename(transfer.localPath) : basename(transfer.remotePath);
    return `${transfer.direction === 'upload' ? '上传' : '下载'}：${name || '-'}`;
  }, [transfer]);

  return (
    <div className="h-full w-full flex flex-col" style={{ backgroundColor: 'var(--sidebar-bg)' }}>
      <div
        className="h-10 px-3 flex items-center justify-between"
        style={{ borderBottom: '1px solid var(--border-secondary)' }}
      >
        <div className="min-w-0 flex items-center gap-2">
          <div className="text-[11px] font-extrabold uppercase tracking-widest" style={{ color: 'var(--text-muted)' }}>
            Files
          </div>
          <div className="text-[11px] font-mono truncate" style={{ color: 'var(--text-secondary)' }} title={currentPath}>
            {currentPath}
          </div>
          {!connected && (
            <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
              （等待连接）
            </div>
          )}
        </div>

        <div className="flex items-center gap-1">
          <button
            className="p-1.5 rounded hover:bg-white/5 disabled:opacity-50"
            style={{ color: 'var(--text-secondary)' }}
            onClick={() => void refresh()}
            title="刷新"
            disabled={loading}
          >
            <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
          </button>
          <button
            className="p-1.5 rounded hover:bg-white/5 disabled:opacity-50"
            style={{ color: 'var(--accent-blue)' }}
            onClick={() => void onUpload()}
            title="上传（也支持拖拽到窗口）"
            disabled={loading || !connected}
          >
            <Upload size={16} />
          </button>
          <button
            className="p-1.5 rounded hover:bg-white/5 disabled:opacity-50"
            style={{ color: 'var(--accent-emerald)' }}
            onClick={() => void onDownload()}
            title="下载"
            disabled={loading || !connected || !selected || selected.isDir}
          >
            <Download size={16} />
          </button>
          <button
            className="p-1.5 rounded hover:bg-white/5 disabled:opacity-50"
            style={{ color: 'var(--accent-red)' }}
            onClick={() => void onDelete()}
            title="删除"
            disabled={loading || !connected || !selected || selected.name === '..'}
          >
            <Trash2 size={16} />
          </button>
        </div>
      </div>

      {transfer && (
        <div
          className="mx-3 mt-3 p-2 rounded text-xs"
          style={{
            backgroundColor: 'rgba(59, 130, 246, 0.08)',
            border: '1px solid rgba(59, 130, 246, 0.25)',
            color: 'var(--text-secondary)',
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="font-mono truncate" title={transferTitle}>
              {transferTitle}
            </div>
            <div className="font-mono whitespace-nowrap flex items-center gap-2">
              <span>
                {transfer.total != null
                  ? `${formatSize(transfer.transferred)} / ${formatSize(transfer.total)}`
                  : formatSize(transfer.transferred)}
              </span>
              <span style={{ color: transfer.done ? (transfer.ok ? 'var(--accent-emerald)' : 'var(--accent-red)') : 'var(--text-muted)' }}>
                {transferStatusText}
              </span>
            </div>
          </div>
          <div className="mt-2 h-1.5 rounded overflow-hidden" style={{ backgroundColor: 'rgba(255,255,255,0.08)' }}>
            <div
              className={transferPercent == null && !transfer.done ? 'h-full animate-pulse' : 'h-full'}
              style={{
                width: transferPercent != null ? `${transferPercent}%` : transfer.done ? '100%' : '45%',
                backgroundColor: transfer.ok ? 'var(--accent-blue)' : 'var(--accent-red)',
                transition: 'width 120ms linear',
              }}
            />
          </div>
        </div>
      )}

      {error && (
        <div
          className="mx-3 mt-3 p-2 rounded text-xs"
          style={{
            backgroundColor: 'rgba(239, 68, 68, 0.12)',
            border: '1px solid rgba(239, 68, 68, 0.35)',
            color: 'var(--text-secondary)',
          }}
        >
          {error}
        </div>
      )}

      <div className="flex-1 overflow-auto">
        <table className="w-full text-xs table-fixed">
          <colgroup>
            <col />
            <col style={{ width: 120 }} />
            <col style={{ width: 180 }} />
          </colgroup>
          <thead
            className="z-10"
            style={{
              // 表头需要不透明，否则滚动时内容会“透出来”影响阅读
              backgroundColor: 'var(--menu-bar-bg)',
              borderBottom: '1px solid var(--border-secondary)',
              position: 'sticky',
              top: 0,
            }}
          >
            <tr>
              <th className="text-left px-3 py-2 font-black uppercase tracking-widest" style={{ color: 'var(--text-muted)' }}>
                名称
              </th>
              <th
                className="text-right px-3 py-2 font-black uppercase tracking-widest whitespace-nowrap"
                style={{ color: 'var(--text-muted)' }}
              >
                大小
              </th>
              <th
                className="text-right px-3 py-2 font-black uppercase tracking-widest whitespace-nowrap"
                style={{ color: 'var(--text-muted)' }}
              >
                修改时间
              </th>
            </tr>
          </thead>
          <tbody>
            {files.map((f) => {
              const isSelected = selectedPath === f.path;
              return (
                <tr
                  key={f.path}
                  onClick={() => onSelectEntry(f)}
                  onDoubleClick={() => void onOpenEntry(f)}
                  className="cursor-pointer hover:bg-white/5"
                  style={{
                    borderBottom: '1px solid var(--border-secondary)',
                    backgroundColor: isSelected ? 'rgba(37, 99, 235, 0.12)' : 'transparent',
                  }}
                >
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-2 min-w-0">
                      {f.isDir ? (
                        <Folder size={16} style={{ color: 'var(--accent-blue)' }} />
                      ) : (
                        <File size={16} style={{ color: 'var(--text-secondary)' }} />
                      )}
                      <span className="truncate" style={{ color: 'var(--text-primary)' }} title={f.name}>
                        {f.name}
                      </span>
                    </div>
                  </td>
                  <td className="px-3 py-2 font-mono text-right whitespace-nowrap" style={{ color: 'var(--text-secondary)' }}>
                    {f.isDir ? '-' : formatSize(f.size)}
                  </td>
                  <td className="px-3 py-2 font-mono text-right whitespace-nowrap" style={{ color: 'var(--text-secondary)' }}>
                    {formatTime(f.mtime)}
                  </td>
                </tr>
              );
            })}
            {files.length === 0 && !error && (
              <tr>
                <td colSpan={3} className="px-3 py-6 text-center" style={{ color: 'var(--text-muted)' }}>
                  {connected ? (loading ? '加载中...' : '空目录') : '请先连接会话'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div
        className="h-8 px-3 flex items-center justify-between text-[11px]"
        style={{ borderTop: '1px solid var(--border-secondary)', color: 'var(--text-muted)' }}
      >
        <div>{files.length} 项</div>
        <div className="font-mono">{selected?.isDir ? '' : selected?.name ?? ''}</div>
      </div>
    </div>
  );
};
