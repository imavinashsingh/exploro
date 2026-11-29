import { create } from "zustand";

import type { EvidenceSelection } from "./evidencePanel.logic";

/** The run and scenario each thread's Evidence tab shows, so the Test run card can point at one. */
export const useEvidenceSelectionStore = create<{
  readonly byThreadKey: Readonly<Record<string, EvidenceSelection>>;
  readonly select: (threadKey: string, selection: EvidenceSelection) => void;
}>()((set) => ({
  byThreadKey: {},
  select: (threadKey, selection) =>
    set((state) => ({ byThreadKey: { ...state.byThreadKey, [threadKey]: selection } })),
}));
