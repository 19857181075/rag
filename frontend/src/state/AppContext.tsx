import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { listKBs, listTags } from "../api/client";
import type { KnowledgeBase, Tag } from "../api/types";

const SELECTED_KB_KEY = "tagrag:selected-kb";

interface AppContextValue {
  kbs: KnowledgeBase[];
  selectedKbId: string | null;
  selectedKb: KnowledgeBase | null;
  tags: Tag[];
  loadingKbs: boolean;
  loadingTags: boolean;
  kbError: string | null;
  selectKb: (kbId: string) => void;
  refreshKBs: (preferredId?: string) => Promise<KnowledgeBase[]>;
  refreshTags: () => Promise<Tag[]>;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [kbs, setKbs] = useState<KnowledgeBase[]>([]);
  const [selectedKbId, setSelectedKbId] = useState<string | null>(() =>
    window.localStorage.getItem(SELECTED_KB_KEY),
  );
  const [tags, setTags] = useState<Tag[]>([]);
  const [loadingKbs, setLoadingKbs] = useState(true);
  const [loadingTags, setLoadingTags] = useState(false);
  const [kbError, setKbError] = useState<string | null>(null);

  const refreshKBs = useCallback(async (preferredId?: string): Promise<KnowledgeBase[]> => {
    setLoadingKbs(true);
    try {
      const data = await listKBs();
      setKbs(data);
      setKbError(null);
      setSelectedKbId((current) => {
        const target = preferredId ?? current;
        if (target && data.some((item) => item.id === target)) return target;
        return data[0]?.id ?? null;
      });
      return data;
    } catch (error) {
      setKbError((error as Error).message);
      throw error;
    } finally {
      setLoadingKbs(false);
    }
  }, []);

  const refreshTags = useCallback(async (): Promise<Tag[]> => {
    if (!selectedKbId) {
      setTags([]);
      return [];
    }
    setLoadingTags(true);
    try {
      const data = await listTags(selectedKbId);
      setTags(data);
      return data;
    } finally {
      setLoadingTags(false);
    }
  }, [selectedKbId]);

  useEffect(() => {
    refreshKBs().catch(() => undefined);
  }, [refreshKBs]);

  useEffect(() => {
    if (selectedKbId) {
      window.localStorage.setItem(SELECTED_KB_KEY, selectedKbId);
    } else {
      window.localStorage.removeItem(SELECTED_KB_KEY);
    }
  }, [selectedKbId]);

  useEffect(() => {
    if (!selectedKbId) {
      setTags([]);
      return;
    }
    let cancelled = false;
    setLoadingTags(true);
    listTags(selectedKbId)
      .then((data) => {
        if (!cancelled) setTags(data);
      })
      .catch(() => {
        if (!cancelled) setTags([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingTags(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedKbId]);

  const selectKb = useCallback((kbId: string) => {
    setSelectedKbId(kbId);
  }, []);

  const selectedKb = useMemo(
    () => kbs.find((item) => item.id === selectedKbId) ?? null,
    [kbs, selectedKbId],
  );

  const value = useMemo<AppContextValue>(
    () => ({
      kbs,
      selectedKbId,
      selectedKb,
      tags,
      loadingKbs,
      loadingTags,
      kbError,
      selectKb,
      refreshKBs,
      refreshTags,
    }),
    [
      kbs,
      selectedKbId,
      selectedKb,
      tags,
      loadingKbs,
      loadingTags,
      kbError,
      selectKb,
      refreshKBs,
      refreshTags,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const context = useContext(AppContext);
  if (!context) throw new Error("useApp must be used inside AppProvider");
  return context;
}
