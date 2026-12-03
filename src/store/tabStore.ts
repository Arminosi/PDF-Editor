import { create } from 'zustand';
import type { StoredSessionState } from '../utils/pdfStorage';
import type { PDFFileHandle } from '../core/DocumentFile';

export interface DocumentTabEntry {
  id: string;
  fileName: string;
  data: ArrayBuffer;
  session: StoredSessionState;
  isDirty: boolean;
  fileHandle?: PDFFileHandle;
}

interface TabState {
  tabs: DocumentTabEntry[];
  activeTabId: string | null;

  openOrFocusTab: (entry: Omit<DocumentTabEntry, 'id'> & { id?: string }) => string;
  updateTabSnapshot: (id: string, patch: Partial<Omit<DocumentTabEntry, 'id'>>) => void;
  setActiveTabId: (id: string | null) => void;
  removeTab: (id: string) => DocumentTabEntry | null;
  clearTabs: () => void;
}

export const useTabStore = create<TabState>((set, get) => ({
  tabs: [],
  activeTabId: null,

  openOrFocusTab: (entry) => {
    const id = entry.id ?? `tab-${crypto.randomUUID()}`;
    set(state => {
      const idx = state.tabs.findIndex(t => t.id === id);
      if (idx >= 0) {
        const updated = [...state.tabs];
        updated[idx] = { ...entry, id };
        return { tabs: updated, activeTabId: id };
      }
      return { tabs: [...state.tabs, { ...entry, id }], activeTabId: id };
    });
    return id;
  },

  updateTabSnapshot: (id, patch) => {
    set(state => ({
      tabs: state.tabs.map(tab => (tab.id === id ? { ...tab, ...patch } : tab)),
    }));
  },

  setActiveTabId: (id) => set({ activeTabId: id }),

  removeTab: (id) => {
    const state = get();
    const index = state.tabs.findIndex(t => t.id === id);
    if (index === -1) return null;
    const nextTabs = state.tabs.filter(t => t.id !== id);
    let nextActive: DocumentTabEntry | null = null;
    if (state.activeTabId === id) {
      nextActive = nextTabs[Math.min(index, nextTabs.length - 1)] ?? null;
    } else {
      nextActive = nextTabs.find(t => t.id === state.activeTabId) ?? null;
    }
    set({ tabs: nextTabs, activeTabId: nextActive?.id ?? null });
    return nextActive;
  },

  clearTabs: () => set({ tabs: [], activeTabId: null }),
}));
