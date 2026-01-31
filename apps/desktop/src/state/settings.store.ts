import { create } from 'zustand';

export type HighlightRule = {
  id: string;
  name: string;
  pattern: string;
  color: string;
  enabled: boolean;
};

interface SettingsState {
  theme: 'dark' | 'light';

  // 终端字体颜色（全局覆盖；为 null 表示跟随主题默认）
  terminalForegroundOverride: string | null;

  // 终端字体大小（全局）
  terminalFontSize: number;

  // 文件夹颜色（用于会话树区分；key 为规范化后的 folderId，例如：生产/华东）
  folderColors: Record<string, string>;

  // 关键字高亮（全局规则）
  highlightRules: HighlightRule[];

  init: () => void;
  toggleTheme: () => void;

  setTerminalForegroundOverride: (color: string | null) => void;
  setTerminalFontSize: (size: number) => void;

  setFolderColor: (folderKey: string, color: string) => void;
  clearFolderColor: (folderKey: string) => void;

  addHighlightRule: () => void;
  updateHighlightRule: (id: string, patch: Partial<Omit<HighlightRule, 'id'>>) => void;
  removeHighlightRule: (id: string) => void;
  resetHighlightRules: () => void;
  mergeHighlightRules: (incoming: Array<Omit<HighlightRule, 'id'>>) => { added: number; skipped: number };
}

const THEME_KEY = 'my-mobax:theme';
const TERMINAL_FG_KEY = 'my-mobax:terminalForegroundOverride';
const TERMINAL_FONT_SIZE_KEY = 'my-mobax:terminalFontSize';
const FOLDER_COLORS_KEY = 'my-mobax:folderColors';
const HIGHLIGHT_RULES_KEY = 'my-mobax:highlightRules';
const HIGHLIGHT_RULES_VERSION_KEY = 'my-mobax:highlightRulesVersion';
const HIGHLIGHT_RULES_VERSION = 'v2';

const LEGACY_IFACE_NAME_PATTERN_V1 =
  '\\b(?:Gi|GigabitEthernet|Te|TenGigabitEthernet|Eth|Ethernet|Fa|FastEthernet|Po|Port-channel|Vlan|Lo|Loopback|XGigabitEthernet)\\s*\\d+(?:/\\d+){0,3}\\b|\\b(?:GE|XGE)\\d+/\\d+/\\d+\\b';

const DEFAULT_HIGHLIGHT_RULES: HighlightRule[] = [
  {
    id: 'status_warning',
    name: '告警/警告（黄）',
    pattern:
      '/\\b(?:warning|warn|retry|delay|high|overload|congested)\\b|packet\\s+loss|input\\s+errors?|output\\s+errors?|late\\s+collision|queue\\s+drop/i',
    color: '#facc15',
    enabled: true,
  },
  {
    id: 'status_error',
    name: '错误/异常（红）',
    pattern:
      '/\\b(?:error|failed|fail|invalid|denied|timeout|unreachable|disconnected|disconnect(?:ed)?|critical|alarm)\\b|\\bdown\\b|down\\/down|administratively\\s+down|\\bcrc\\b|\\bdrop(?:ped)?\\b|\\bdiscard(?:ed)?\\b|\\bflapping\\b/i',
    color: '#ef4444',
    enabled: true,
  },
  {
    id: 'status_success',
    name: '正常/成功（绿）',
    pattern:
      '/\\b(?:up|ok|success|established|full|ready|active|enabled|connected)\\b|up\\/up|link\\s+up|lineproto-?up/i',
    color: '#10b981',
    enabled: true,
  },
  {
    id: 'iface_name',
    name: '接口名称',
    pattern:
      '/\\b(?:Vlanif|Vlan)\\d+(?:\\/\\d+){0,3}\\b|\\b(?:Gi|GigabitEthernet|Te|TenGigabitEthernet|Fa|FastEthernet|Eth|Ethernet|XGigabitEthernet|TwentyFiveGigE|FortyGigE|HundredGigE|Po|Port-channel|Bundle-Ether|Eth-Trunk|Bridge-Aggregation|Lo|Loopback)\\s*\\d+(?:\\/\\d+){0,3}\\b|\\b(?:GE|XGE)\\s*\\d+(?:\\/\\d+){1,3}\\b/i',
    color: '#22d3ee',
    enabled: true,
  },
];

const normalizeHexColor = (raw: string): string | null => {
  const trimmed = raw.trim();
  if (!/^#[0-9a-fA-F]{6}$/.test(trimmed)) return null;
  return trimmed.toLowerCase();
};

export const useSettingsStore = create<SettingsState>((set, get) => ({
  theme: 'dark',
  terminalForegroundOverride: null,
  terminalFontSize: 14,
  folderColors: {},
  highlightRules: DEFAULT_HIGHLIGHT_RULES,

  init: () => {
    const storedTheme = localStorage.getItem(THEME_KEY);
    const theme = storedTheme === 'light' || storedTheme === 'dark' ? storedTheme : 'dark';
    document.documentElement.setAttribute('data-theme', theme);

    const storedFg = localStorage.getItem(TERMINAL_FG_KEY);
    const terminalForegroundOverride = storedFg && storedFg.trim().length > 0 ? storedFg.trim() : null;

    const storedFontSize = localStorage.getItem(TERMINAL_FONT_SIZE_KEY);
    const terminalFontSizeRaw = storedFontSize ? Number(storedFontSize) : NaN;
    const terminalFontSize = Number.isFinite(terminalFontSizeRaw)
      ? Math.max(10, Math.min(24, Math.round(terminalFontSizeRaw)))
      : 14;

    let highlightRules = DEFAULT_HIGHLIGHT_RULES;
    const storedVersion = localStorage.getItem(HIGHLIGHT_RULES_VERSION_KEY);
    if (storedVersion !== HIGHLIGHT_RULES_VERSION) {
      // 版本升级：清理历史高亮规则（例如从 CRT 导入的超大量规则），统一回到当前默认集合。
      highlightRules = DEFAULT_HIGHLIGHT_RULES;
      try {
        localStorage.setItem(HIGHLIGHT_RULES_KEY, JSON.stringify(DEFAULT_HIGHLIGHT_RULES));
        localStorage.setItem(HIGHLIGHT_RULES_VERSION_KEY, HIGHLIGHT_RULES_VERSION);
      } catch {
        // ignore
      }
    } else {
      const storedRules = localStorage.getItem(HIGHLIGHT_RULES_KEY);
      if (storedRules) {
        let sanitizedLoaded: HighlightRule[] | null = null;
        let removedOnLoad = false;
        let migratedOnLoad = false;
        try {
          const parsed = JSON.parse(storedRules) as unknown;
          if (Array.isArray(parsed)) {
            const loadedRaw = parsed
              .filter((r) => r && typeof r === 'object')
              .map((r: any) => ({
                id: typeof r.id === 'string' ? r.id : `rule_${Date.now()}`,
                name: typeof r.name === 'string' ? r.name : '未命名',
                pattern: typeof r.pattern === 'string' ? r.pattern : '',
                color: typeof r.color === 'string' ? r.color : '#ef4444',
                enabled: typeof r.enabled === 'boolean' ? r.enabled : true,
              }));

            const loaded = loadedRaw.map((r) => {
              if (r.id !== 'iface_name') return r;
              if (r.pattern.trim() !== LEGACY_IFACE_NAME_PATTERN_V1) return r;
              migratedOnLoad = true;
              return { ...r, pattern: DEFAULT_HIGHLIGHT_RULES.find((x) => x.id === 'iface_name')?.pattern ?? r.pattern };
            });

            // 删除已知的异常规则组：例如“贵州”（导入后规则太多/误匹配时，用户要求移除）
            sanitizedLoaded = loaded.filter((r) => r.name.trim() !== '贵州');
            removedOnLoad = sanitizedLoaded.length !== loaded.length;

            // 合并默认规则：保留用户已有配置，并补齐新版本新增的默认规则
            const loadedIds = new Set(sanitizedLoaded.map((r) => r.id));
            highlightRules = [...sanitizedLoaded, ...DEFAULT_HIGHLIGHT_RULES.filter((r) => !loadedIds.has(r.id))];
          }
        } catch {
          // ignore
        }

        // 若发生了清理/迁移（比如移除“贵州”或升级接口正则），同步回写，避免每次启动都重复处理。
        if (sanitizedLoaded && (removedOnLoad || migratedOnLoad)) {
          try {
            localStorage.setItem(HIGHLIGHT_RULES_KEY, JSON.stringify(sanitizedLoaded));
          } catch {
            // ignore
          }
        }
      }
    }

    let folderColors: Record<string, string> = {};
    const storedFolderColors = localStorage.getItem(FOLDER_COLORS_KEY);
    if (storedFolderColors) {
      try {
        const parsed = JSON.parse(storedFolderColors) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const loaded: Record<string, string> = {};
          for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
            const folderKey = typeof k === 'string' ? k.trim() : '';
            const colorRaw = typeof v === 'string' ? v : '';
            if (!folderKey) continue;
            const color = normalizeHexColor(colorRaw);
            if (!color) continue;
            loaded[folderKey] = color;
          }
          folderColors = loaded;
        }
      } catch {
        // ignore
      }
    }

    set({ theme, terminalForegroundOverride, terminalFontSize, folderColors, highlightRules });
  },

  toggleTheme: () => {
    const next = get().theme === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem(THEME_KEY, next);
    set({ theme: next });
  },

  setTerminalForegroundOverride: (color) => {
    const normalized = color && color.trim().length > 0 ? color.trim() : null;
    if (normalized) localStorage.setItem(TERMINAL_FG_KEY, normalized);
    else localStorage.removeItem(TERMINAL_FG_KEY);
    set({ terminalForegroundOverride: normalized });
  },

  setTerminalFontSize: (size) => {
    if (!Number.isFinite(size)) return;
    const normalized = Math.max(10, Math.min(24, Math.round(size)));
    localStorage.setItem(TERMINAL_FONT_SIZE_KEY, String(normalized));
    set({ terminalFontSize: normalized });
  },

  setFolderColor: (folderKey, color) => {
    const key = folderKey.trim();
    if (!key) return;
    const normalizedColor = normalizeHexColor(color);
    if (!normalizedColor) return;

    const next = { ...get().folderColors, [key]: normalizedColor };
    localStorage.setItem(FOLDER_COLORS_KEY, JSON.stringify(next));
    set({ folderColors: next });
  },

  clearFolderColor: (folderKey) => {
    const key = folderKey.trim();
    if (!key) return;

    const existing = get().folderColors;
    if (!(key in existing)) return;

    const next = { ...existing };
    delete next[key];
    if (Object.keys(next).length === 0) localStorage.removeItem(FOLDER_COLORS_KEY);
    else localStorage.setItem(FOLDER_COLORS_KEY, JSON.stringify(next));
    set({ folderColors: next });
  },

  addHighlightRule: () => {
    const id = `rule_${Date.now()}_${Math.random().toString(16).slice(2)}`;
    const next: HighlightRule = { id, name: '新规则', pattern: '', color: '#ef4444', enabled: true };
    const rules = [...get().highlightRules, next];
    localStorage.setItem(HIGHLIGHT_RULES_KEY, JSON.stringify(rules));
    set({ highlightRules: rules });
  },

  updateHighlightRule: (id, patch) => {
    const rules = get().highlightRules.map((r) => (r.id === id ? { ...r, ...patch } : r));
    localStorage.setItem(HIGHLIGHT_RULES_KEY, JSON.stringify(rules));
    set({ highlightRules: rules });
  },

  removeHighlightRule: (id) => {
    const rules = get().highlightRules.filter((r) => r.id !== id);
    localStorage.setItem(HIGHLIGHT_RULES_KEY, JSON.stringify(rules));
    set({ highlightRules: rules });
  },

  resetHighlightRules: () => {
    localStorage.setItem(HIGHLIGHT_RULES_KEY, JSON.stringify(DEFAULT_HIGHLIGHT_RULES));
    localStorage.setItem(HIGHLIGHT_RULES_VERSION_KEY, HIGHLIGHT_RULES_VERSION);
    set({ highlightRules: DEFAULT_HIGHLIGHT_RULES });
  },

  mergeHighlightRules: (incoming) => {
    const existing = get().highlightRules;
    const normalizeKey = (r: { pattern: string; color: string; enabled: boolean }) =>
      `${r.pattern.trim()}__${r.color.trim().toLowerCase()}__${r.enabled ? '1' : '0'}`;

    const existingKeys = new Set(existing.map((r) => normalizeKey(r)));
    let added = 0;
    let skipped = 0;
    const merged = [...existing];

    for (const r of incoming) {
      const pattern = (r.pattern ?? '').trim();
      if (!pattern) {
        skipped += 1;
        continue;
      }
      const color = (r.color ?? '').trim() || '#ef4444';
      const enabled = typeof r.enabled === 'boolean' ? r.enabled : true;
      const name = (r.name ?? '').trim() || '导入规则';

      const key = normalizeKey({ pattern, color, enabled });
      if (existingKeys.has(key)) {
        skipped += 1;
        continue;
      }
      existingKeys.add(key);

      merged.push({
        id: `rule_${Date.now()}_${Math.random().toString(16).slice(2)}`,
        name,
        pattern,
        color,
        enabled,
      });
      added += 1;
    }

    localStorage.setItem(HIGHLIGHT_RULES_KEY, JSON.stringify(merged));
    set({ highlightRules: merged });
    return { added, skipped };
  },
}));
