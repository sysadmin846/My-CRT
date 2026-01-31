import React, { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Columns3, Database, Download, Eye, Folder, Play, RefreshCcw, Table2 } from 'lucide-react';
import { save as saveDialog } from '@tauri-apps/api/dialog';
import { writeTextFile } from '@tauri-apps/api/fs';
import {
  dbListDatabases,
  dbListColumns,
  dbListSchemas,
  dbListTables,
  dbPreviewTable,
  dbQuery,
  dbTestConnection,
  isTauriRuntime,
  type DbColumnInfo,
  type DbQueryResponse,
  type DbTableInfo,
} from '../services/coreBridge';
import { useSessionsStore } from '../state/sessions.store';

const DEFAULT_LIMIT = 2000;
const KEY_SEP = '\u0000';

const joinKey = (...parts: Array<string | null | undefined>): string => parts.map((p) => p ?? '').join(KEY_SEP);

const escapeCsvCell = (value: string): string => {
  const raw = value ?? '';
  if (raw.includes('"') || raw.includes(',') || raw.includes('\n') || raw.includes('\r')) {
    return `"${raw.replace(/\"/g, '""')}"`;
  }
  return raw;
};

const buildCsv = (columns: string[], rows: string[][]): string => {
  const lines: string[] = [];
  lines.push(columns.map(escapeCsvCell).join(','));
  for (const row of rows) {
    lines.push(row.map(escapeCsvCell).join(','));
  }
  return `${lines.join('\n')}\n`;
};

interface DatabaseViewProps {
  sessionId: string;
}

export const DatabaseView: React.FC<DatabaseViewProps> = ({ sessionId }) => {
  const session = useSessionsStore((s) => s.getSessionById(sessionId));

  const [sql, setSql] = useState('SELECT 1;');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [result, setResult] = useState<DbQueryResponse | null>(null);

  const [databases, setDatabases] = useState<string[]>([]);
  const [schemasByDb, setSchemasByDb] = useState<Record<string, string[]>>({});
  const [tablesByKey, setTablesByKey] = useState<Record<string, DbTableInfo[]>>({});
  const [columnsByKey, setColumnsByKey] = useState<Record<string, DbColumnInfo[]>>({});
  const [expandedDbKeys, setExpandedDbKeys] = useState<Set<string>>(new Set());
  const [expandedSchemaKeys, setExpandedSchemaKeys] = useState<Set<string>>(new Set());
  const [selectedDatabase, setSelectedDatabase] = useState<string | null>(null);
  const [selectedSchema, setSelectedSchema] = useState<string | null>(null);
  const [selectedTable, setSelectedTable] = useState<string | null>(null);
  const [explorerBusy, setExplorerBusy] = useState(false);
  const [explorerError, setExplorerError] = useState<string | null>(null);
  const [loadingKeys, setLoadingKeys] = useState<Set<string>>(new Set());
  const [previewLimit, setPreviewLimit] = useState<number>(200);

  useEffect(() => {
    setMessage(null);
    setResult(null);
    setExplorerError(null);
    setDatabases([]);
    setSchemasByDb({});
    setTablesByKey({});
    setColumnsByKey({});
    setExpandedDbKeys(new Set());
    setExpandedSchemaKeys(new Set());
    setSelectedDatabase(null);
    setSelectedSchema(null);
    setSelectedTable(null);
    setLoadingKeys(new Set());
    setPreviewLimit(200);
  }, [sessionId]);

  const isDbSession = Boolean(
    session && (session.connectionType === 'db_mysql' || session.connectionType === 'db_postgres')
  );

  const isPostgres = Boolean(session && session.connectionType === 'db_postgres');

  const title = useMemo(() => {
    if (!session) return '数据库';
    const kind = session.connectionType === 'db_postgres' ? 'PostgreSQL' : 'MySQL';
    const dbName = session.dbName && session.dbName.trim().length > 0 ? session.dbName.trim() : '（未指定库）';
    return `${kind}  ${session.username}@${session.host}:${session.port}  ${dbName}`;
  }, [session]);

  const canExport = Boolean(result && result.columns.length > 0);
  const hasRows = Boolean(result && result.columns.length > 0);
  const hasAffectedRows = Boolean(result && (result.rowsAffected ?? null) != null && !hasRows);

  const selectedColumnsKey =
    selectedDatabase && selectedTable ? joinKey(selectedDatabase, selectedSchema ?? '', selectedTable) : null;
  const selectedColumns: DbColumnInfo[] | null =
    selectedColumnsKey && columnsByKey[selectedColumnsKey] ? columnsByKey[selectedColumnsKey] : null;
  const columnsLoading = Boolean(
    selectedDatabase &&
      selectedTable &&
      loadingKeys.has(joinKey('columns', selectedDatabase, selectedSchema ?? '', selectedTable))
  );

  const setKeyLoading = (key: string, loading: boolean) => {
    setLoadingKeys((prev) => {
      const next = new Set(prev);
      if (loading) next.add(key);
      else next.delete(key);
      return next;
    });
  };

  const refreshExplorer = async () => {
    if (!isDbSession || !session) return;
    if (!isTauriRuntime()) {
      setExplorerError('当前运行环境不支持数据库对象浏览（请使用 Tauri 桌面端运行）');
      return;
    }

    setExplorerBusy(true);
    setExplorerError(null);
    setSchemasByDb({});
    setTablesByKey({});
    setColumnsByKey({});
    setExpandedDbKeys(new Set());
    setExpandedSchemaKeys(new Set());
    setSelectedDatabase(null);
    setSelectedSchema(null);
    setSelectedTable(null);
    setLoadingKeys(new Set());
    try {
      const list = await dbListDatabases(sessionId);
      setDatabases(list);

      const preferredDb = session.dbName?.trim() ? session.dbName.trim() : null;
      const initialDb = preferredDb && list.includes(preferredDb) ? preferredDb : null;
      if (initialDb) {
        setSelectedDatabase(initialDb);
        setExpandedDbKeys(new Set([initialDb]));

        if (session.connectionType === 'db_postgres') {
          const schemaKey = joinKey('schemas', initialDb);
          setKeyLoading(schemaKey, true);
          try {
            const schemas = await dbListSchemas(sessionId, initialDb);
            setSchemasByDb((prev) => ({ ...prev, [initialDb]: schemas }));
          } finally {
            setKeyLoading(schemaKey, false);
          }
        } else {
          const tablesKey = joinKey(initialDb, '');
          const loadingKey = joinKey('tables', initialDb, '');
          setKeyLoading(loadingKey, true);
          try {
            const tables = await dbListTables(sessionId, initialDb, null);
            setTablesByKey((prev) => ({ ...prev, [tablesKey]: tables }));
          } finally {
            setKeyLoading(loadingKey, false);
          }
        }
      }
    } catch (e) {
      setExplorerError(e instanceof Error ? e.message : String(e));
      setDatabases([]);
    } finally {
      setExplorerBusy(false);
    }
  };

  useEffect(() => {
    if (!isDbSession || !session) return;
    if (!isTauriRuntime()) return;
    void refreshExplorer();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  const ensureSchemasLoaded = async (db: string) => {
    if (!isDbSession || !session) return;
    if (!isTauriRuntime()) return;
    if (session.connectionType !== 'db_postgres') return;
    if (schemasByDb[db]) return;

    const key = joinKey('schemas', db);
    setKeyLoading(key, true);
    setExplorerError(null);
    try {
      const schemas = await dbListSchemas(sessionId, db);
      setSchemasByDb((prev) => ({ ...prev, [db]: schemas }));
    } catch (e) {
      setExplorerError(e instanceof Error ? e.message : String(e));
    } finally {
      setKeyLoading(key, false);
    }
  };

  const ensureTablesLoaded = async (db: string, schema: string | null) => {
    if (!isDbSession || !session) return;
    if (!isTauriRuntime()) return;

    const tablesKey = joinKey(db, schema ?? '');
    if (tablesByKey[tablesKey]) return;

    const key = joinKey('tables', db, schema ?? '');
    setKeyLoading(key, true);
    setExplorerError(null);
    try {
      const tables = await dbListTables(sessionId, db, schema);
      setTablesByKey((prev) => ({ ...prev, [tablesKey]: tables }));
    } catch (e) {
      setExplorerError(e instanceof Error ? e.message : String(e));
    } finally {
      setKeyLoading(key, false);
    }
  };

  const ensureColumnsLoaded = async (db: string, schema: string | null, table: string) => {
    if (!isDbSession || !session) return;
    if (!isTauriRuntime()) return;

    const tableName = table.trim();
    if (!tableName) return;

    const columnsKey = joinKey(db, schema ?? '', tableName);
    if (columnsByKey[columnsKey]) return;

    const key = joinKey('columns', db, schema ?? '', tableName);
    setKeyLoading(key, true);
    setExplorerError(null);
    try {
      const columns = await dbListColumns(sessionId, db, schema, tableName);
      setColumnsByKey((prev) => ({ ...prev, [columnsKey]: columns }));
    } catch (e) {
      setExplorerError(e instanceof Error ? e.message : String(e));
    } finally {
      setKeyLoading(key, false);
    }
  };

  const selectTable = (db: string, schema: string | null, table: string) => {
    setSelectedDatabase(db);
    setSelectedSchema(schema);
    setSelectedTable(table);
    void ensureColumnsLoaded(db, schema, table);
  };

  const toggleDatabase = async (db: string) => {
    setSelectedDatabase(db);
    setSelectedSchema(null);
    setSelectedTable(null);
    setExpandedSchemaKeys((prev) => {
      const next = new Set(prev);
      for (const k of prev) {
        if (k.startsWith(`${db}${KEY_SEP}`)) next.delete(k);
      }
      return next;
    });

    const expanded = expandedDbKeys.has(db);
    setExpandedDbKeys((prev) => {
      const next = new Set(prev);
      if (expanded) next.delete(db);
      else next.add(db);
      return next;
    });
    if (expanded) return;

    if (session?.connectionType === 'db_postgres') {
      await ensureSchemasLoaded(db);
    } else {
      await ensureTablesLoaded(db, null);
    }
  };

  const toggleSchema = async (db: string, schema: string) => {
    setSelectedDatabase(db);
    setSelectedSchema(schema);
    setSelectedTable(null);

    const schemaKey = joinKey(db, schema);
    const expanded = expandedSchemaKeys.has(schemaKey);
    setExpandedSchemaKeys((prev) => {
      const next = new Set(prev);
      if (expanded) next.delete(schemaKey);
      else next.add(schemaKey);
      return next;
    });
    if (expanded) return;
    await ensureTablesLoaded(db, schema);
  };

  const normalizePreviewLimit = (raw: number): number => {
    if (!Number.isFinite(raw)) return 200;
    const v = Math.floor(raw);
    if (v <= 0) return 200;
    return Math.min(v, 20000);
  };

  const onPreview = async () => {
    if (!isDbSession || !session) return;
    if (!isTauriRuntime()) {
      window.alert('当前运行环境不支持数据库连接（请使用 Tauri 桌面端运行）');
      return;
    }
    if (!selectedDatabase || !selectedTable) {
      setMessage('请先在左侧选择表');
      return;
    }

    const limit = normalizePreviewLimit(previewLimit);
    setBusy(true);
    setMessage(null);
    try {
      const r = await dbPreviewTable(sessionId, selectedDatabase, isPostgres ? selectedSchema : null, selectedTable, limit);
      setResult(r);
      const suffix = r.truncated ? `（已截断，最多 ${limit} 行）` : '';
      setMessage(`预览完成：${r.rows.length} 行${suffix}`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setResult(null);
      setMessage(`预览失败：${msg}`);
    } finally {
      setBusy(false);
    }
  };

	  const onTest = async () => {
	    if (!isDbSession || !session) return;
	    if (!isTauriRuntime()) {
	      window.alert('当前运行环境不支持数据库连接（请使用 Tauri 桌面端运行）');
	      return;
	    }

	    setBusy(true);
	    setMessage(null);
	    try {
	      await dbTestConnection(sessionId);
	      setMessage('连接成功');
	      void refreshExplorer();
	    } catch (e) {
	      const msg = e instanceof Error ? e.message : String(e);
	      setMessage(`连接失败：${msg}`);
	    } finally {
	      setBusy(false);
	    }
	  };

  const onRun = async () => {
    if (!isDbSession || !session) return;
    if (!isTauriRuntime()) {
      window.alert('当前运行环境不支持数据库连接（请使用 Tauri 桌面端运行）');
      return;
    }

    const trimmed = sql.trim();
    if (!trimmed) return;

    setBusy(true);
    setMessage(null);
    try {
      const r = await dbQuery(sessionId, trimmed, DEFAULT_LIMIT);
      setResult(r);
      if (r.columns.length > 0) {
        const suffix = r.truncated ? `（已截断，最多 ${DEFAULT_LIMIT} 行）` : '';
        setMessage(`查询完成：${r.rows.length} 行${suffix}`);
      } else if (r.rowsAffected != null) {
        setMessage(`执行完成：影响行数 ${r.rowsAffected}`);
      } else {
        setMessage('执行完成');
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setResult(null);
      setMessage(`执行失败：${msg}`);
    } finally {
      setBusy(false);
    }
  };

  const onExportCsv = async () => {
    if (!result || result.columns.length === 0) return;
    if (!isTauriRuntime()) {
      window.alert('当前运行环境不支持导出（请使用 Tauri 桌面端运行）');
      return;
    }

    try {
      const filePath = await saveDialog({
        defaultPath: 'my-mobax-export.csv',
        filters: [{ name: 'CSV', extensions: ['csv'] }],
      });
      if (!filePath) return;

      const csv = buildCsv(result.columns, result.rows);
      await writeTextFile(filePath, csv);
      setMessage(`已导出：${filePath}`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setMessage(`导出失败：${msg}`);
    }
  };

  if (!session) {
    return (
      <div className="h-full w-full flex items-center justify-center" style={{ color: 'var(--text-muted)' }}>
        会话不存在
      </div>
    );
  }

  if (!isDbSession) {
    return (
      <div className="h-full w-full flex items-center justify-center" style={{ color: 'var(--text-muted)' }}>
        该会话不是数据库类型（请在会话编辑里选择数据库类型）
      </div>
    );
  }

  return (
    <div className="h-full w-full flex flex-col min-h-0">
      <div
        className="h-10 px-4 flex items-center justify-between"
        style={{ borderBottom: '1px solid var(--border-secondary)', backgroundColor: 'rgba(0,0,0,0.12)' }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <Database size={16} style={{ color: 'var(--accent-blue)' }} />
          <div className="text-xs font-mono truncate" style={{ color: 'var(--text-secondary)' }} title={title}>
            {title}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            className="px-2 py-1 rounded text-xs flex items-center gap-1 disabled:opacity-50"
            style={{ backgroundColor: 'var(--tab-bg)', color: 'var(--text-secondary)', border: '1px solid var(--border-secondary)' }}
            onClick={() => void onTest()}
            disabled={busy}
            title="测试连接"
          >
            <RefreshCcw size={14} />
            <span>测试</span>
          </button>
          <button
            className="px-2 py-1 rounded text-xs flex items-center gap-1 disabled:opacity-50"
            style={{ backgroundColor: 'var(--tab-active-bg)', color: 'var(--text-primary)', border: '1px solid var(--border-secondary)' }}
            onClick={() => void onRun()}
            disabled={busy || sql.trim().length === 0}
            title="执行 SQL（最多返回 2000 行）"
          >
            <Play size={14} />
            <span>执行</span>
          </button>
          <button
            className="px-2 py-1 rounded text-xs flex items-center gap-1 disabled:opacity-50"
            style={{ backgroundColor: 'var(--tab-bg)', color: 'var(--text-secondary)', border: '1px solid var(--border-secondary)' }}
            onClick={() => void onExportCsv()}
            disabled={busy || !canExport}
            title="导出 CSV（结果集）"
          >
            <Download size={14} />
            <span>CSV</span>
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-0 flex">
        {/* 左侧：数据库对象树（DataGrip 风格） */}
        <aside
          className="w-72 flex flex-col min-h-0"
          style={{ borderRight: '1px solid var(--border-secondary)', backgroundColor: 'rgba(0,0,0,0.12)' }}
        >
          <div
            className="h-10 px-3 flex items-center justify-between"
            style={{ borderBottom: '1px solid var(--border-secondary)' }}
          >
            <div className="text-[10px] font-black uppercase tracking-widest" style={{ color: 'var(--text-muted)' }}>
              Objects
            </div>
            <button
              className="p-1.5 rounded hover:bg-white/5 disabled:opacity-50"
              style={{ color: 'var(--text-secondary)', border: '1px solid var(--border-secondary)' }}
              onClick={() => void refreshExplorer()}
              disabled={explorerBusy}
              title="刷新对象树"
            >
              <RefreshCcw size={14} />
            </button>
          </div>

          <div className="flex-1 overflow-auto p-2 space-y-1">
            {explorerError && (
              <div
                className="text-xs px-2 py-1.5 rounded"
                style={{
                  backgroundColor: 'rgba(239,68,68,0.12)',
                  border: '1px solid var(--border-secondary)',
                  color: 'var(--text-secondary)',
                }}
              >
                {explorerError}
              </div>
            )}

            {explorerBusy && databases.length === 0 ? (
              <div className="text-xs px-2 py-1.5" style={{ color: 'var(--text-muted)' }}>
                加载中...
              </div>
            ) : databases.length === 0 ? (
              <div className="text-xs px-2 py-1.5" style={{ color: 'var(--text-muted)' }}>
                暂无数据库（或无权限）
              </div>
            ) : (
              databases.map((db) => {
                const dbExpanded = expandedDbKeys.has(db);
                const dbLoading = loadingKeys.has(joinKey('schemas', db)) || loadingKeys.has(joinKey('tables', db, ''));
                const dbActive = selectedDatabase === db && selectedSchema == null && selectedTable == null;

                const schemas = isPostgres ? schemasByDb[db] ?? null : null;
                const mysqlTables = !isPostgres ? tablesByKey[joinKey(db, '')] ?? null : null;

                return (
                  <div key={db} className="space-y-0.5">
                    <div
                      className="flex items-center gap-1 px-2 py-1.5 rounded cursor-pointer select-none"
                      style={{
                        backgroundColor: dbActive ? 'rgba(37,99,235,0.12)' : 'transparent',
                        border: dbActive ? '1px solid rgba(59,130,246,0.25)' : '1px solid transparent',
                      }}
                      onClick={() => void toggleDatabase(db)}
                      title={db}
                    >
                      <div className="w-4 flex items-center justify-center" style={{ color: 'var(--text-tertiary)' }}>
                        {dbExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      </div>
                      <Database size={14} style={{ color: 'var(--accent-blue)' }} />
                      <div className="text-xs font-mono truncate" style={{ color: 'var(--text-secondary)' }}>
                        {db}
                      </div>
                      {dbLoading && (
                        <div className="ml-auto text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          ...
                        </div>
                      )}
                    </div>

                    {dbExpanded && isPostgres && (
                      <div className="pl-4 space-y-0.5">
                        {schemas == null ? (
                          <div className="text-xs px-2 py-1.5" style={{ color: 'var(--text-muted)' }}>
                            加载中...
                          </div>
                        ) : schemas.length === 0 ? (
                          <div className="text-xs px-2 py-1.5" style={{ color: 'var(--text-muted)' }}>
                            无 schema
                          </div>
                        ) : (
                          schemas.map((schema) => {
                            const schemaKey = joinKey(db, schema);
                            const schemaExpanded = expandedSchemaKeys.has(schemaKey);
                            const schemaLoading = loadingKeys.has(joinKey('tables', db, schema));
                            const schemaActive = selectedDatabase === db && selectedSchema === schema && selectedTable == null;
                            const tables = tablesByKey[joinKey(db, schema)] ?? null;

                            return (
                              <div key={schema} className="space-y-0.5">
                                <div
                                  className="flex items-center gap-1 px-2 py-1.5 rounded cursor-pointer select-none"
                                  style={{
                                    backgroundColor: schemaActive ? 'rgba(37,99,235,0.10)' : 'transparent',
                                    border: schemaActive ? '1px solid rgba(59,130,246,0.22)' : '1px solid transparent',
                                  }}
                                  onClick={() => void toggleSchema(db, schema)}
                                  title={schema}
                                >
                                  <div className="w-4 flex items-center justify-center" style={{ color: 'var(--text-tertiary)' }}>
                                    {schemaExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                                  </div>
                                  <Folder size={14} style={{ color: 'var(--text-tertiary)' }} />
                                  <div className="text-xs font-mono truncate" style={{ color: 'var(--text-secondary)' }}>
                                    {schema}
                                  </div>
                                  {schemaLoading && (
                                    <div className="ml-auto text-[10px]" style={{ color: 'var(--text-muted)' }}>
                                      ...
                                    </div>
                                  )}
                                </div>

                                {schemaExpanded && (
                                  <div className="pl-4 space-y-0.5">
                                    {tables == null ? (
                                      <div className="text-xs px-2 py-1.5" style={{ color: 'var(--text-muted)' }}>
                                        加载中...
                                      </div>
                                    ) : tables.length === 0 ? (
                                      <div className="text-xs px-2 py-1.5" style={{ color: 'var(--text-muted)' }}>
                                        无表
                                      </div>
                                    ) : (
                                      tables.map((t) => {
                                        const active = selectedDatabase === db && selectedSchema === schema && selectedTable === t.name;
                                        return (
                                          <div
                                            key={t.name}
                                            className="flex items-center gap-2 px-2 py-1.5 rounded cursor-pointer select-none"
                                            style={{
                                              backgroundColor: active ? 'rgba(37,99,235,0.12)' : 'transparent',
                                              border: active ? '1px solid rgba(59,130,246,0.25)' : '1px solid transparent',
                                            }}
                                            onClick={() => {
                                              selectTable(db, schema, t.name);
                                            }}
                                            title={t.name}
                                          >
                                            <Table2 size={14} style={{ color: 'var(--text-tertiary)' }} />
                                            <div className="text-xs font-mono truncate" style={{ color: 'var(--text-secondary)' }}>
                                              {t.name}
                                            </div>
                                            <div className="ml-auto text-[10px]" style={{ color: 'var(--text-muted)' }}>
                                              {t.tableType}
                                            </div>
                                          </div>
                                        );
                                      })
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })
                        )}
                      </div>
                    )}

                    {dbExpanded && !isPostgres && (
                      <div className="pl-4 space-y-0.5">
                        {mysqlTables == null ? (
                          <div className="text-xs px-2 py-1.5" style={{ color: 'var(--text-muted)' }}>
                            加载中...
                          </div>
                        ) : mysqlTables.length === 0 ? (
                          <div className="text-xs px-2 py-1.5" style={{ color: 'var(--text-muted)' }}>
                            无表
                          </div>
                        ) : (
                          mysqlTables.map((t) => {
                            const active = selectedDatabase === db && selectedTable === t.name;
                            return (
                              <div
                                key={t.name}
                                className="flex items-center gap-2 px-2 py-1.5 rounded cursor-pointer select-none"
                                style={{
                                  backgroundColor: active ? 'rgba(37,99,235,0.12)' : 'transparent',
                                  border: active ? '1px solid rgba(59,130,246,0.25)' : '1px solid transparent',
                                }}
                                onClick={() => {
                                  selectTable(db, null, t.name);
                                }}
                                title={t.name}
                              >
                                <Table2 size={14} style={{ color: 'var(--text-tertiary)' }} />
                                <div className="text-xs font-mono truncate" style={{ color: 'var(--text-secondary)' }}>
                                  {t.name}
                                </div>
                                <div className="ml-auto text-[10px]" style={{ color: 'var(--text-muted)' }}>
                                  {t.tableType}
                                </div>
                              </div>
                            );
                          })
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </aside>

        {/* 右侧：SQL 控制台（保留原有能力） */}
        <section className="flex-1 min-w-0">
          <div className="p-4 flex flex-col gap-3 h-full min-h-0">
            {selectedDatabase && selectedTable && (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Columns3 size={14} style={{ color: 'var(--text-tertiary)' }} />
                    <div className="text-xs font-mono truncate" style={{ color: 'var(--text-secondary)' }}>
                      {isPostgres
                        ? `${selectedDatabase}.${selectedSchema ?? 'public'}.${selectedTable}`
                        : `${selectedDatabase}.${selectedTable}`}
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <div className="text-[10px] font-black uppercase tracking-widest" style={{ color: 'var(--text-muted)' }}>
                      LIMIT
                    </div>
                    <input
                      type="number"
                      value={previewLimit}
                      min={1}
                      max={20000}
                      onChange={(e) => setPreviewLimit(normalizePreviewLimit(Number(e.target.value)))}
                      className="w-20 rounded px-2 py-1 text-xs outline-none font-mono"
                      style={{
                        backgroundColor: 'var(--modal-input-bg)',
                        border: '1px solid var(--border-tertiary)',
                        color: 'var(--text-primary)',
                      }}
                      title="预览行数（1~20000）"
                    />
                    <button
                      className="px-2 py-1 rounded text-xs flex items-center gap-1 disabled:opacity-50"
                      style={{
                        backgroundColor: 'var(--tab-active-bg)',
                        color: 'var(--text-primary)',
                        border: '1px solid var(--border-secondary)',
                      }}
                      onClick={() => void onPreview()}
                      disabled={busy}
                      title="预览表数据"
                    >
                      <Eye size={14} />
                      <span>预览</span>
                    </button>
                  </div>
                </div>

                <div className="overflow-auto rounded" style={{ maxHeight: 220, border: '1px solid var(--border-secondary)' }}>
                  {columnsLoading ? (
                    <div className="text-xs px-3 py-2" style={{ color: 'var(--text-muted)' }}>
                      字段加载中...
                    </div>
                  ) : selectedColumns && selectedColumns.length > 0 ? (
                    <table className="w-full table-fixed text-xs" style={{ borderCollapse: 'separate', borderSpacing: 0 }}>
                      <colgroup>
                        <col style={{ width: '30%' }} />
                        <col style={{ width: '26%' }} />
                        <col style={{ width: '10%' }} />
                        <col style={{ width: '18%' }} />
                        <col style={{ width: '16%' }} />
                      </colgroup>
                      <thead
                        style={{
                          backgroundColor: 'rgba(0,0,0,0.35)',
                          position: 'sticky',
                          top: 0,
                          zIndex: 5,
                        }}
                      >
                        <tr>
                          <th
                            className="px-3 py-2 text-left font-semibold truncate"
                            style={{ color: 'var(--text-secondary)', borderBottom: '1px solid var(--border-secondary)' }}
                          >
                            字段
                          </th>
                          <th
                            className="px-3 py-2 text-left font-semibold truncate"
                            style={{ color: 'var(--text-secondary)', borderBottom: '1px solid var(--border-secondary)' }}
                          >
                            类型
                          </th>
                          <th
                            className="px-3 py-2 text-left font-semibold truncate"
                            style={{ color: 'var(--text-secondary)', borderBottom: '1px solid var(--border-secondary)' }}
                          >
                            可空
                          </th>
                          <th
                            className="px-3 py-2 text-left font-semibold truncate"
                            style={{ color: 'var(--text-secondary)', borderBottom: '1px solid var(--border-secondary)' }}
                          >
                            默认值
                          </th>
                          <th
                            className="px-3 py-2 text-left font-semibold truncate"
                            style={{ color: 'var(--text-secondary)', borderBottom: '1px solid var(--border-secondary)' }}
                          >
                            备注
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {selectedColumns.map((c) => (
                          <tr key={c.name} style={{ borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                            <td className="px-3 py-2 truncate" style={{ color: 'var(--text-primary)' }} title={c.name}>
                              {c.name}
                            </td>
                            <td className="px-3 py-2 truncate" style={{ color: 'var(--text-primary)' }} title={c.dataType}>
                              {c.dataType}
                            </td>
                            <td className="px-3 py-2" style={{ color: 'var(--text-primary)' }}>
                              {c.nullable ? 'YES' : 'NO'}
                            </td>
                            <td
                              className="px-3 py-2 truncate"
                              style={{ color: 'var(--text-primary)' }}
                              title={c.defaultValue ?? ''}
                            >
                              {c.defaultValue ?? ''}
                            </td>
                            <td className="px-3 py-2 truncate" style={{ color: 'var(--text-primary)' }} title={c.extra ?? ''}>
                              {c.extra ?? ''}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : (
                    <div className="text-xs px-3 py-2" style={{ color: 'var(--text-muted)' }}>
                      暂无字段信息
                    </div>
                  )}
                </div>
              </div>
            )}

            <div className="space-y-1">
              <div className="text-[10px] font-black uppercase tracking-widest" style={{ color: 'var(--text-muted)' }}>
                SQL
              </div>
              <textarea
                value={sql}
                onChange={(e) => setSql(e.target.value)}
                className="w-full rounded px-3 py-2 text-sm outline-none font-mono"
                style={{
                  height: 120,
                  resize: 'vertical',
                  backgroundColor: 'var(--modal-input-bg)',
                  border: '1px solid var(--border-tertiary)',
                  color: 'var(--text-primary)',
                }}
                placeholder="例如：SELECT * FROM your_table LIMIT 10;"
              />
            </div>

            {message && (
              <div
                className="text-xs px-3 py-2 rounded"
                style={{
                  backgroundColor:
                    message.startsWith('执行失败') || message.startsWith('连接失败') ? 'rgba(239,68,68,0.12)' : 'rgba(34,211,238,0.10)',
                  border: '1px solid var(--border-secondary)',
                  color: 'var(--text-secondary)',
                }}
              >
                {message}
              </div>
            )}

            <div className="flex-1 min-h-0 overflow-auto rounded" style={{ border: '1px solid var(--border-secondary)' }}>
              {hasRows && result ? (
                <table className="w-full table-fixed text-xs" style={{ borderCollapse: 'separate', borderSpacing: 0 }}>
                  <colgroup>
                    {result.columns.map((_, idx) => (
                      <col key={idx} />
                    ))}
                  </colgroup>
                  <thead
                    style={{
                      backgroundColor: 'rgba(0,0,0,0.35)',
                      position: 'sticky',
                      top: 0,
                      zIndex: 5,
                    }}
                  >
                    <tr>
                      {result.columns.map((c) => (
                        <th
                          key={c}
                          className="px-3 py-2 text-left font-semibold truncate"
                          style={{ color: 'var(--text-secondary)', borderBottom: '1px solid var(--border-secondary)' }}
                          title={c}
                        >
                          {c}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {result.rows.map((row, rIdx) => (
                      <tr key={rIdx} style={{ borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                        {row.map((cell, cIdx) => (
                          <td key={cIdx} className="px-3 py-2 truncate" style={{ color: 'var(--text-primary)' }} title={cell}>
                            {cell}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : hasAffectedRows && result ? (
                <div className="h-full w-full flex items-center justify-center" style={{ color: 'var(--text-muted)' }}>
                  影响行数：{result.rowsAffected}
                </div>
              ) : (
                <div className="h-full w-full flex items-center justify-center" style={{ color: 'var(--text-muted)' }}>
                  暂无结果
                </div>
              )}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};
