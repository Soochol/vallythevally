import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { kstDateOf } from "../../chart/barJump";
import { moveReasonHistoryQuery } from "../../session/moveReasons";
import { moveReasonHistoryLine } from "../move-reason/moveReasonModel";
import { useShownReasons } from "../move-reason/useShownReasons";
import { TipNote, TipRow, TipText } from "../overlay/TipContent";

const HOVER_SETTLE_MS = 150;
const SHOWN_PAST_DAYS = 3;

interface ReasonsProps {
  readonly symbol: SymbolCode;
  readonly onRendered: () => void;
}

function SettledReasons({ symbol, onRendered }: ReasonsProps) {
  const today = kstDateOf(Math.floor(Date.now() / 1000));
  const shown = useShownReasons(symbol, null);
  const history = useInfiniteQuery(moveReasonHistoryQuery(symbol, today));
  const past = (history.data?.pages[0]?.days ?? []).flatMap((day) => moveReasonHistoryLine(day, today) ?? []).slice(0, SHOWN_PAST_DAYS);
  const rows = shown.kind === "found" ? shown.card.rows : [];
  useLayoutEffect(onRendered);
  if (rows.length === 0 && past.length === 0) return null;

  return (
    <div className="home-tip-reasons" data-testid="home-theme-reasons">
      {rows.map((row) => (
        <div key={row.key}>
          <TipRow name={row.label}>{row.since}</TipRow>
          <p>{row.message}</p>
        </div>
      ))}
      {shown.kind === "none" && <TipRow name="오늘">없음</TipRow>}
      {past.length > 0 && (
        <div className="home-tip-past">
          <TipNote>지난 이유</TipNote>
          {past.map((line) => (
            <div key={line.date}>
              <TipRow name={line.label} tone={line.direction}>
                최대 {line.peak}
              </TipRow>
              <TipText>{line.message}</TipText>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function HomeThemeReasons({ symbol, onRendered }: ReasonsProps) {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), HOVER_SETTLE_MS);
    return () => clearTimeout(timer);
  }, []);
  return settled ? <SettledReasons symbol={symbol} onRendered={onRendered} /> : null;
}
