import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { KiwoomTheme } from "../../api/generated/KiwoomTheme";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { getJson } from "../../api/http";
import { withReadRetry } from "../../api/retry";
import { useMarketThemes } from "../../session/marketOverview";
import { useSelectionStore } from "../../stores/selection";
import { useSendSymbol } from "../pages/sendSymbol";
import { EmptyNote, Loaded, PartView } from "./CardPart";
import { formatCount, signedRate, toneOf } from "./marketFormat";

const THEME_SKELETON = { shape: "card", minHeight: "var(--mk-skeleton-sector)" } as const;

function ThemeRow({
  theme,
  maxAbsRate,
  onOpenLeader,
  busyLeader,
}: {
  theme: KiwoomTheme;
  maxAbsRate: number;
  onOpenLeader: (name: string) => void;
  busyLeader: string | null;
}) {
  const tone = toneOf(theme.changeRate);
  const widthPct = maxAbsRate > 0 ? (Math.abs(theme.changeRate) / maxAbsRate) * 50 : 0;

  return (
    <li className="mk-theme-row" data-code={theme.code} data-tone={tone}>
      <div className="mk-theme-line1">
        <strong className="mk-theme-name">{theme.name}</strong>
        <span className="mk-bar-track mk-sector-track" aria-hidden="true">
          {theme.changeRate !== 0 && (
            <i
              data-side={tone}
              style={{
                width: `${widthPct}%`,
                [theme.changeRate < 0 ? "right" : "left"]: "50%",
              }}
            />
          )}
        </span>
        <span className="mk-theme-rate mk-num" data-tone={tone}>{signedRate(theme.changeRate)}</span>
      </div>
      <div className="mk-theme-line2">
        <span>{formatCount(theme.stockCount)}종목</span>
        <span data-tone="up">상승 {formatCount(theme.rising)}</span>
        <span data-tone="down">하락 {formatCount(theme.falling)}</span>
        {theme.leaders.length > 0 && (
          <span className="mk-theme-leaders" aria-label={`${theme.name} 주도 종목`}>
            {theme.leaders.map((leader) => (
              <button
                key={leader}
                type="button"
                className="mk-leader-btn"
                disabled={busyLeader === leader}
                onClick={() => onOpenLeader(leader)}
              >
                {leader}
              </button>
            ))}
          </span>
        )}
      </div>
    </li>
  );
}

function ThemeList({
  themes,
  onOpenLeader,
  busyLeader,
}: {
  themes: readonly KiwoomTheme[];
  onOpenLeader: (name: string) => void;
  busyLeader: string | null;
}) {
  const ranked = useMemo(() => {
    const items = [...themes].sort((a, b) => b.changeRate - a.changeRate);
    let maxAbsRate = 0;
    for (const theme of items) {
      const abs = Math.abs(theme.changeRate);
      if (Number.isFinite(abs) && abs > maxAbsRate) maxAbsRate = abs;
    }
    return { items, maxAbsRate };
  }, [themes]);

  if (ranked.items.length === 0) return <EmptyNote>표시할 장중 테마가 없습니다</EmptyNote>;

  return (
    <ul className="mk-theme-list" aria-label="장중 테마 목록">
      {ranked.items.map((theme) => (
        <ThemeRow
          key={theme.code}
          theme={theme}
          maxAbsRate={ranked.maxAbsRate}
          onOpenLeader={onOpenLeader}
          busyLeader={busyLeader}
        />
      ))}
    </ul>
  );
}

export function ThemeRotationPanel({ enabled }: { enabled: boolean }) {
  const query = useMarketThemes({ enabled });
  const send = useSendSymbol();
  const [busyLeader, setBusyLeader] = useState<string | null>(null);
  const requestIdRef = useRef(0);
  const requestAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestAbortRef.current?.abort();
      requestAbortRef.current = null;
    };
  }, []);

  const openLeader = useCallback(async (leaderName: string) => {
    requestAbortRef.current?.abort();
    const controller = new AbortController();
    requestAbortRef.current = controller;
    const requestId = ++requestIdRef.current;
    setBusyLeader(leaderName);
    try {
      const rows = await withReadRetry(
        (s) => getJson<SymbolInfo[]>(`/api/symbols?q=${encodeURIComponent(leaderName)}`, s),
        controller.signal,
      );
      if (!mountedRef.current || requestId !== requestIdRef.current) return;
      const exact = rows.find((row) => row.name === leaderName) ?? rows[0];
      if (exact !== undefined) {
        send({ code: exact.code, name: exact.name });
      } else {
        useSelectionStore.getState().showToast("종목 정보를 찾지 못했습니다");
      }
    } catch {
      if (mountedRef.current && requestId === requestIdRef.current && !controller.signal.aborted) {
        useSelectionStore.getState().showToast("종목 정보를 찾지 못했습니다");
      }
    } finally {
      if (requestAbortRef.current === controller) requestAbortRef.current = null;
      if (mountedRef.current && requestId === requestIdRef.current) {
        setBusyLeader(null);
      }
    }
  }, [send]);

  return (
    <Loaded query={query} label="장중 테마" skeleton={THEME_SKELETON}>
      {(card) => (
        <PartView part={card.themes}>
          {(themes) => (
            <ThemeList themes={themes} onOpenLeader={openLeader} busyLeader={busyLeader} />
          )}
        </PartView>
      )}
    </Loaded>
  );
}
