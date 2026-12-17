import { create } from "zustand";
import type { KstDate } from "../api/generated/KstDate";
import type { LinkColor } from "../api/generated/LinkColor";

export interface GroupDateEntry {
  readonly date: KstDate;
  readonly seq: number;
}

interface GroupDateState {
  readonly dates: Partial<Record<LinkColor, GroupDateEntry>>;
  publishGroupDate(link: LinkColor, date: KstDate): void;
}

let nextSeq = 0;

export const useGroupDateStore = create<GroupDateState>((set) => ({
  dates: {},
  publishGroupDate: (link, date) => {
    const seq = ++nextSeq;
    set((state) => ({
      dates: { ...state.dates, [link]: { date, seq } },
    }));
  },
}));
