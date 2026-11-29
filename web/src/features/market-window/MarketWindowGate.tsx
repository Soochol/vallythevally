import { type ReactNode, useRef } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useSymbolInfo } from "../../api/queries";
import type { WindowId } from "../../layout/kinds";
import { isIndexCode } from "../../lib/symbol";
import { useBookReplayStore } from "../../stores/bookReplay";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { linkedWindowSymbol, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { EmptyState } from "../overlay/State";
import { openSystemSettings } from "../system-settings/open";
import { useTickReplayMatch } from "../tick-replay/scope";

export function useLinkedSymbol(id: WindowId): SymbolCode | null {
  const activeCell = useSelectionStore((s) => s.activeCell);
  return useLayoutStore((s) => linkedWindowSymbol(s.layout, id, activeCell, s.groupSymbols));
}

function usePastReplayActive(code: SymbolCode | null, id: WindowId): boolean {
  const pointedSymbol = useBookReplayStore((s) => s.pointed?.symbol ?? null);
  const tickMatch = useTickReplayMatch(id, code ?? undefined);
  if (code === null) return false;
  return tickMatch !== null || pointedSymbol === code;
}

export function FeedConnectGate({ message, testId }: { message?: string | null; testId?: string }) {
  return (
    <div className="mw-gate" data-testid={testId} title={message ?? undefined}>
      <EmptyState title="키움 연결 전입니다" action="연결" onAction={() => openSystemSettings("kiwoom")}>
        {message && <p>{message}</p>}
      </EmptyState>
    </div>
  );
}

export function MarketWindowGate({ id, children }: { id: WindowId; children(code: SymbolCode): ReactNode }) {
  const code = useLinkedSymbol(id);
  const link = useKiwoomLinkStore((s) => s.status);
  const pastReplay = usePastReplayActive(code, id);
  const everConnected = useRef(false);
  if (link?.state === "connected") everConnected.current = true;
  if (code === null) return <EmptyState title="연동된 종목이 없습니다" />;
  if (isIndexCode(code)) return <EmptyState title="이 창은 주식만 보입니다" />;
  const blocked =
    link !== null
    && !pastReplay
    && (link.state === "noKey" || (!everConnected.current && (link.state === "disconnected" || link.state === "failed")));
  if (blocked) return <FeedConnectGate testId="market-window-gate" message={link.message} />;
  return <>{children(code)}</>;
}

export function PreparingBody({ code, kindName }: { code: SymbolCode; kindName: string }) {
  const name = useSymbolInfo(code).data?.name ?? code;
  return (
    <div className="mw-preparing" data-testid="market-window-preparing" data-symbol={code}>
      <b>{name}</b>
      <span>{kindName} 준비 중</span>
    </div>
  );
}
