import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { kstDateOf } from "../../chart/barJump";
import { moveReasonHistoryQuery } from "../../session/moveReasons";
import { moveReasonHistoryLine } from "../move-reason/moveReasonModel";
import { useShownReasons } from "../move-reason/useShownReasons";

const HOVER_SETTLE_MS = 150;
const SHOWN_PAST_DAYS = 3;

function SettledReasons({ symbol }: { readonly symbol: SymbolCode }) {
  const today = kstDateOf(Math.floor(Date.now() / 1000));
  const shown = useShownReasons(symbol, null);
  const history = useInfiniteQuery(moveReasonHistoryQuery(symbol, today));
  const past = (history.data?.pages[0]?.days ?? []).flatMap((day) => moveReasonHistoryLine(day, today) ?? []).slice(0, SHOWN_PAST_DAYS);
  const rows = shown.kind === "found" ? shown.card.rows : [];
  if (rows.length === 0 && past.length === 0) return null;

  return (
    <div className="home-tip-reasons" data-testid="home-theme-reasons">
      {rows.map((row) => (
        <div key={row.key}>
          <small className="home-tip-line">
            <span>{row.label}</span>
            <span className="num">{row.since}</span>
          </small>
          <p>{row.message}</p>
        </div>
      ))}
      {shown.kind === "none" && (
        <small className="home-tip-line">
          <span>오늘</span>
          <span>없음</span>
        </small>
      )}
      {past.length > 0 && (
        <div className="home-tip-past">
          <small>지난 이유</small>
          {past.map((line) => (
            <div key={line.date}>
              <div className="home-tip-line">
                <span>{line.label}</span>
                <span className="num" data-tone={line.direction}>
                  최대 {line.peak}
                </span>
              </div>
              <p>{line.message}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function HomeThemeReasons({ symbol }: { readonly symbol: SymbolCode }) {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), HOVER_SETTLE_MS);
    return () => clearTimeout(timer);
  }, []);
  return settled ? <SettledReasons symbol={symbol} /> : null;
}
