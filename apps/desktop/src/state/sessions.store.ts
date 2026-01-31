import { create } from 'zustand';
import type { SessionInfo, UpsertSessionPayload } from '../types/core';
import * as coreBridge from '../services/coreBridge';

interface SessionsState {
  sessions: SessionInfo[];
  tabs: string[];
  activeTabId: string | null;
  loading: boolean;
  error: string | null;

  loadSessions: () => Promise<void>;
  getSessionById: (id: string) => SessionInfo | undefined;

  setActiveTabId: (id: string) => void;
  openTab: (id: string) => void;
  closeTab: (id: string) => Promise<void>;

  upsertSession: (payload: UpsertSessionPayload) => Promise<SessionInfo[]>;
  deleteSession: (id: string) => Promise<void>;
}

export const useSessionsStore = create<SessionsState>((set, get) => ({
  sessions: [],
  tabs: [],
  activeTabId: null,
  loading: false,
  error: null,

  loadSessions: async () => {
    set({ loading: true, error: null });
    try {
      const sessions = await coreBridge.listSessions();
      set({ sessions, loading: false });
    } catch (error) {
      console.error('[ui] list_sessions failed', error);
      set({ loading: false, error: error instanceof Error ? error.message : String(error) });
    }
  },

  getSessionById: (id) => get().sessions.find((s) => s.id === id),

  setActiveTabId: (id) => set({ activeTabId: id }),

  openTab: (id) =>
    set((state) => ({
      tabs: state.tabs.includes(id) ? state.tabs : [...state.tabs, id],
      activeTabId: id,
    })),

  closeTab: async (id) => {
    set((state) => {
      const nextTabs = state.tabs.filter((t) => t !== id);
      const nextActive =
        state.activeTabId === id ? (nextTabs.length > 0 ? nextTabs[nextTabs.length - 1] : null) : state.activeTabId;
      return { tabs: nextTabs, activeTabId: nextActive };
    });

    try {
      await coreBridge.disconnect(id);
    } catch {
      // 断开失败不阻塞 UI（可能已断开）
    }
  },

  upsertSession: async (payload) => {
    set({ error: null });
    try {
      const sessions = await coreBridge.upsertSession(payload);
      set({ sessions });
      return sessions;
    } catch (error) {
      console.error('[ui] upsert_session failed', error);
      const message = error instanceof Error ? error.message : String(error);
      set({ error: message });
      throw error;
    }
  },

  deleteSession: async (id) => {
    set({ error: null });
    try {
      await get().closeTab(id);
      await coreBridge.deleteSession(id);
      // 以后台为准重新拉取，避免出现“看起来没删掉”的错觉
      await get().loadSessions();
    } catch (error) {
      console.error('[ui] delete_session failed', error);
      const message = error instanceof Error ? error.message : String(error);
      set({ error: message });
      throw error;
    }
  },
}));
