export type Protocol = 'ssh' | 'telnet' | 'serial';

export type ConnectionType = 'network_device' | 'linux_host' | 'db_mysql' | 'db_postgres';

export interface SessionInfo {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  protocol: Protocol;
  folderId?: string | null;
  connectionType?: ConnectionType | null;
  dbName?: string | null;
  highlightEnabled?: boolean | null;
  terminalForegroundOverrideEnabled?: boolean | null;
}

export interface UpsertSessionPayload {
  id?: string;
  name: string;
  host: string;
  port: number;
  username: string;
  protocol: Protocol;
  folderId?: string | null;
  connectionType?: ConnectionType | null;
  dbName?: string | null;
  highlightEnabled?: boolean | null;
  terminalForegroundOverrideEnabled?: boolean | null;
  password?: string;
}

export type TerminalStatus = 'connecting' | 'connected' | 'disconnected' | 'error';

export type CoreEvent =
  | { type: 'terminal:data'; sessionId: string; data: string }
  | { type: 'terminal:status'; sessionId: string; status: TerminalStatus; message?: string | null };

export interface RemoteFileEntry {
  name: string;
  path: string;
  isDir: boolean;
  size?: number | null;
  mtime?: number | null;
  perm?: number | null;
}
