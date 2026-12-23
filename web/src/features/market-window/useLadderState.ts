import { useMemo } from "react";
import type { Fundamentals } from "../../api/generated/Fundamentals";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import type { Venue } from "../../api/generated/Venue";
import { useFundamentals } from "../../api/queries";
import type { BookFeed } from "../book/useBookFeed";
import { useClosingBook } from "../book/useClosingDepth";
import type { ReplayView } from "../book-replay/replay";
import { type ResolvedLadderMarket, resolveLadderMarket } from "./ladderMarket";
import type { MarketMoment } from "./marketMoment";

export interface LadderStateInput {
  readonly code: SymbolCode;
  readonly venue: Venue;
  readonly info: SymbolInfo | undefined;
  readonly feed: BookFeed;
  readonly replay: ReplayView;
  readonly replayEnabled: boolean;
  readonly moment: MarketMoment;
  readonly fetchEnabled: boolean;
  readonly skipSpreadGap: boolean;
}

export interface LadderState {
  readonly market: ResolvedLadderMarket;
  readonly fundamentals: Fundamentals | undefined;
  readonly closingNote: string | null;
  readonly awaitingOpening: boolean;
}

export function useLadderState({ code, venue, info, feed, replay, replayEnabled, moment, fetchEnabled, skipSpreadGap }: LadderStateInput): LadderState {
  const fundamentals = useFundamentals(code).data;
  const { book, closingNote, awaitingOpening } = useClosingBook({ code, venue, feed, nxtEnabled: info?.nxtEnabled, fetchEnabled, showNote: replay.kind === "live" });
  const { lastPrice, previousClose } = feed;
  const symbolKind = info?.kind ?? null;
  const nxtEnabled = info?.nxtEnabled === true;
  const market = useMemo(
    () => resolveLadderMarket({ book, lastPrice, previousClose, fundamentals, symbolKind, venue, nxtEnabled, replay, replayEnabled, moment, skipSpreadGap, awaitingOpening }),
    [book, lastPrice, previousClose, fundamentals, symbolKind, venue, nxtEnabled, replay, replayEnabled, moment, skipSpreadGap, awaitingOpening],
  );
  return { market, fundamentals, closingNote, awaitingOpening };
}
