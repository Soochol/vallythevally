import { type ReactNode, useRef } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useSymbolInfo } from "../../api/queries";
import type { WindowId } from "../../layout/kinds";
import { isIndexCode } from "../../lib/symbol";
import { touchWindow } from "../../stores/activeWindow";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { chartWindow, linkedWindowSymbol, linkLabel, useLayoutStore } from "../../stores/layout";
import { useReplayStore } from "../../stores/replay";
import { useSelectionStore } from "../../stores/selection";
import { EmptyState } from "../overlay/State";
import { WindowToolbar } from "../ui/WindowRows";
import { openSystemSettings } from "../system-settings/open";
import { useWindowReplayKey } from "../tick-replay/scope";
import { InlineSymbolInput } from "./InlineSymbolInput";
import { useSymbolRowCollapsed } from "./useSymbolRowCollapsed";
import { linkUserText } from "../status/linkText";

export function useLinkedSymbol(id: WindowId): SymbolCode | null {
  const activeCell = useSelectionStore((s) => s.activeCell);
  return useLayoutStore((s) => linkedWindowSymbol(s.layout, id, activeCell, s.groupSymbols));
}

function usePastReplayActive(code: SymbolCode | null, id: WindowId): boolean {
  const key = useWindowReplayKey(id, code ?? undefined);
  return useReplayStore((s) => {
    const phase = key === null ? undefined : s.replays.get(key)?.phase;
    return phase !== undefined && (phase.kind === "tick" || phase.pointed !== null);
  });
}

export function FeedConnectGate({ message, testId }: { message?: string | null; testId?: string }) {
  return (
    <div className="mw-gate" data-testid={testId} title={message ?? undefined}>
      <EmptyState title="시세 연결 전입니다" action="연결" onAction={() => openSystemSettings("kiwoom")}>
        {message && <p>{message}</p>}
      </EmptyState>
    </div>
  );
}

export function UnlinkedEmptyState({ id }: { id: WindowId }) {
  const activeCell = useSelectionStore((s) => s.activeCell);
  const winLink = useLayoutStore((s) => s.layout.windows.find((w) => w.id === id)?.link ?? null);
  const activeSymbol = useLayoutStore((s) => chartWindow(s.layout, activeCell).symbol);
  const canPullActive = winLink !== null && !isIndexCode(activeSymbol);
  const activeName = useSymbolInfo(canPullActive ? activeSymbol : null).data?.name ?? activeSymbol;

  const openSearch = () => {
    touchWindow(id);
    useSelectionStore.getState().openSearch("open");
  };

  const pullActive = () => {
    if (winLink === null || isIndexCode(activeSymbol)) return;
    useLayoutStore.getState().sendSymbolToLink(winLink, activeCell, { code: activeSymbol });
  };

  return (
    <div className="mw-gate" data-testid="unlinked-empty-state">
      <EmptyState title="연동된 종목이 없습니다" action="종목 검색" onAction={openSearch}>
        <div className="mw-unlinked-body">
          {winLink !== null && <p>{linkLabel(winLink)} 색에 연결된 종목이 없습니다.</p>}
          {canPullActive && (
            <button
              type="button"
              className="btn mw-unlinked-pull"
              title={`활성 차트 종목 가져오기 (${activeName})`}
              onClick={pullActive}
            >
              <span className="mw-unlinked-pull-label">활성 차트 종목 가져오기 ({activeName})</span>
            </button>
          )}
        </div>
      </EmptyState>
    </div>
  );
}

function GateSymbolHead({ id, code, testId }: { id: WindowId; code: SymbolCode | null; testId: string }) {
  const name = useSymbolInfo(code).data?.name ?? null;
  return (
    <WindowToolbar className="mw-head">
      <InlineSymbolInput
        windowId={id}
        code={code}
        name={name}
        placeholder="종목 미선택"
        className="mw-head-name"
        testId={testId}
      />
    </WindowToolbar>
  );
}

export function StockSymbolGate({
  id,
  code,
  testId = "market-symbol-name",
}: {
  id: WindowId;
  code: SymbolCode | null;
  testId?: string;
}) {
  const collapsed = useSymbolRowCollapsed(id);
  return (
    <div className="mw-frame">
      {!collapsed && <GateSymbolHead id={id} code={code} testId={testId} />}
      {code === null ? (
        <UnlinkedEmptyState id={id} />
      ) : (
        <div className="mw-gate">
          <EmptyState title="이 창은 주식만 보입니다" />
        </div>
      )}
    </div>
  );
}

export function MarketWindowGate({ id, children }: { id: WindowId; children(code: SymbolCode): ReactNode }) {
  const code = useLinkedSymbol(id);
  const link = useKiwoomLinkStore((s) => s.status);
  const pastReplay = usePastReplayActive(code, id);
  const everConnected = useRef(false);
  if (link?.state === "connected") everConnected.current = true;
  if (code === null || isIndexCode(code)) return <StockSymbolGate id={id} code={code} />;
  const blocked =
    link !== null
    && !pastReplay
    && (link.state === "noKey" || (!everConnected.current && (link.state === "disconnected" || link.state === "failed")));
  if (blocked) return <FeedConnectGate testId="market-window-gate" message={linkUserText(link)} />;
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
