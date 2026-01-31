import { invoke } from '@tauri-apps/api/tauri';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type { CoreEvent, RemoteFileEntry, SessionInfo, UpsertSessionPayload } from '../types/core';

export const CORE_EVENT_NAME = 'core://event';

export type DebugLogLevel = 'debug' | 'info' | 'warn' | 'error';

export function isTauriRuntime(): boolean {
  // Tauri v1 默认不会注入 window.__TAURI__（取决于 tauri.conf.json 的 build.withGlobalTauri），
  // 但一定会注入 window.__TAURI_IPC__，@tauri-apps/api 也是基于它进行通信。
  return typeof window !== 'undefined' && typeof (window as any).__TAURI_IPC__ === 'function';
}

export async function listSessions(): Promise<SessionInfo[]> {
  return await invoke<SessionInfo[]>('list_sessions');
}

export async function upsertSession(payload: UpsertSessionPayload): Promise<SessionInfo[]> {
  return await invoke<SessionInfo[]>('upsert_session', { payload });
}

export async function deleteSession(sessionId: string): Promise<void> {
  // 注意：Tauri 在 JS 侧使用 camelCase 参数名（Rust 的 session_id -> JS 的 sessionId）
  await invoke('delete_session', { sessionId });
}

export async function connect(sessionId: string, cols: number, rows: number): Promise<void> {
  await invoke('connect', { sessionId, cols, rows });
}

export async function write(sessionId: string, data: string): Promise<void> {
  await invoke('write', { sessionId, data });
}

export async function resize(sessionId: string, cols: number, rows: number): Promise<void> {
  await invoke('resize', { sessionId, cols, rows });
}

export async function disconnect(sessionId: string): Promise<void> {
  await invoke('disconnect', { sessionId });
}

export async function sftpListDir(sessionId: string, path: string): Promise<RemoteFileEntry[]> {
  return await invoke<RemoteFileEntry[]>('sftp_list_dir', { sessionId, path });
}

export async function sftpRealpath(sessionId: string, path: string): Promise<string> {
  return await invoke<string>('sftp_realpath', { sessionId, path });
}

export async function sftpDownload(sessionId: string, remotePath: string, localPath: string): Promise<void> {
  await invoke('sftp_download', { sessionId, remotePath, localPath });
}

export async function sftpUpload(sessionId: string, localPath: string, remotePath: string): Promise<void> {
  await invoke('sftp_upload', { sessionId, localPath, remotePath });
}

export async function sftpDelete(sessionId: string, path: string, isDir: boolean): Promise<void> {
  await invoke('sftp_delete', { sessionId, path, isDir });
}

export type DbQueryResponse = {
  columns: string[];
  rows: string[][];
  truncated: boolean;
  rowsAffected: number | null;
};

export type DbTableInfo = {
  name: string;
  tableType: string;
};

export type DbColumnInfo = {
  name: string;
  dataType: string;
  nullable: boolean;
  defaultValue: string | null;
  extra: string | null;
};

export async function dbTestConnection(sessionId: string): Promise<void> {
  await invoke('db_test_connection', { sessionId });
}

export async function dbListDatabases(sessionId: string): Promise<string[]> {
  return await invoke<string[]>('db_list_databases', { sessionId });
}

export async function dbListSchemas(sessionId: string, database: string | null): Promise<string[]> {
  return await invoke<string[]>('db_list_schemas', { sessionId, database });
}

export async function dbListTables(
  sessionId: string,
  database: string | null,
  schema: string | null
): Promise<DbTableInfo[]> {
  return await invoke<DbTableInfo[]>('db_list_tables', { sessionId, database, schema });
}

export async function dbListColumns(
  sessionId: string,
  database: string | null,
  schema: string | null,
  table: string
): Promise<DbColumnInfo[]> {
  return await invoke<DbColumnInfo[]>('db_list_columns', { sessionId, database, schema, table });
}

export async function dbPreviewTable(
  sessionId: string,
  database: string | null,
  schema: string | null,
  table: string,
  limit?: number
): Promise<DbQueryResponse> {
  return await invoke<DbQueryResponse>('db_preview_table', { sessionId, database, schema, table, limit: limit ?? null });
}

export async function dbQuery(sessionId: string, sql: string, limit?: number): Promise<DbQueryResponse> {
  return await invoke<DbQueryResponse>('db_query', { sessionId, sql, limit: limit ?? null });
}

export type SecureCrtKeywordListInfo = {
  fileName: string;
  listName: string;
  matchCase: boolean;
  ruleCount: number;
};

export type SecureCrtScanResult = {
  resolvedConfigDir: string;
  sessionsTotal: number;
  sshSessions: number;
  keywordLists: SecureCrtKeywordListInfo[];
};

export type ImportedHighlightRule = {
  source: string;
  name: string;
  pattern: string;
  color: string;
  enabled: boolean;
};

export type SecureCrtImportResult = {
  resolvedConfigDir: string;
  sessionsImported: number;
  sessionsSkipped: number;
  sessionsSkippedNonSsh: number;
  highlightRules: ImportedHighlightRule[];
};

export async function securecrtScan(configDir: string): Promise<SecureCrtScanResult> {
  return await invoke<SecureCrtScanResult>('securecrt_scan', { configDir });
}

export async function securecrtImport(configDir: string, keywordFiles: string[]): Promise<SecureCrtImportResult> {
  return await invoke<SecureCrtImportResult>('securecrt_import', { configDir, keywordFiles });
}

export async function debugLog(level: DebugLogLevel, message: string): Promise<void> {
  // 允许你在浏览器单独跑 `npm run dev` 时不报错
  if (!isTauriRuntime()) return;
  await invoke('debug_log', { level, message });
}

export async function onCoreEvent(handler: (event: CoreEvent) => void): Promise<UnlistenFn> {
  return await listen<CoreEvent>(CORE_EVENT_NAME, (event) => handler(event.payload));
}
