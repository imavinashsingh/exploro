import { create } from "zustand";

interface EvidenceSelection {
  readonly runId: string;
  readonly index: number;
}

type OpenRuns = Readonly<Record<string, boolean>>;

/**
 * What each thread's Evidence tab shows: the chosen scenario, so the Test run card can point at
 * one, and the attempts the user opened or closed.
 */
export const useEvidenceSelectionStore = create<{
  readonly byThreadKey: Readonly<Record<string, EvidenceSelection>>;
  readonly openRunsByThreadKey: Readonly<Record<string, OpenRuns>>;
  readonly select: (threadKey: string, selection: EvidenceSelection) => void;
  readonly setRunOpen: (threadKey: string, runId: string, open: boolean) => void;
}>()((set) => ({
  byThreadKey: {},
  openRunsByThreadKey: {},
  // Choosing a scenario reopens its attempt, so its proof is never chosen but hidden.
  select: (threadKey, selection) =>
    set((state) => ({
      byThreadKey: { ...state.byThreadKey, [threadKey]: selection },
      openRunsByThreadKey: {
        ...state.openRunsByThreadKey,
        [threadKey]: { ...state.openRunsByThreadKey[threadKey], [selection.runId]: true },
      },
    })),
  setRunOpen: (threadKey, runId, open) =>
    set((state) => ({
      openRunsByThreadKey: {
        ...state.openRunsByThreadKey,
        [threadKey]: { ...state.openRunsByThreadKey[threadKey], [runId]: open },
      },
    })),
}));
