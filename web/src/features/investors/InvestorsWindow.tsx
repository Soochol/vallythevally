import { useCallback } from "react";
import type { InvestorParty } from "../../api/generated/InvestorParty";
import type { InvestorPeriod } from "../../api/generated/InvestorPeriod";
import type { InvestorView } from "../../api/generated/InvestorView";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { ApiRequestError } from "../../api/http";
import { useSymbolInfo } from "../../api/queries";
import { isPublicMode } from "../../api/serverMode";
import type { WindowId } from "../../layout/kinds";
import { NO_SYMBOL_DATA_EDGE } from "../../lib/historyEdge";
import { isIndexCode } from "../../lib/symbol";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { DEFAULT_INVESTOR_VIEW, useLayoutStore } from "../../stores/layout";
import { HistoryEdgeEmpty } from "../history-edge/HistoryEdgeEmpty";
import { InlineSymbolInput } from "../market-window/InlineSymbolInput";
import { MarketSymbolName } from "../market-window/MarketHead";
import { FeedConnectGate, UnlinkedEmptyState, useLinkedSymbol } from "../market-window/MarketWindowGate";
import { useSymbolRowCollapsed } from "../market-window/useSymbolRowCollapsed";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { linkUserText } from "../status/linkText";
import { Segmented } from "../ui/Segmented";
import { WindowToolbar } from "../ui/WindowRows";
import { useWindowVisible } from "../workspace/windowVisibility";
import { InvestorSettings } from "./InvestorSettings";
import { InvestorsFlow } from "./InvestorsFlow";
import "./investors.css";
import { useInvestorDays } from "./useInvestorDays";

const PARTIES: readonly { readonly value: InvestorParty; readonly label: string }[] = [
  { value: "all", label: "모두" },
  { value: "individual", label: "개인" },
  { value: "foreign", label: "외국인" },
  { value: "institution", label: "기관" },
];

const PERIODS: readonly { readonly value: InvestorPeriod; readonly label: string }[] = [
  { value: "d5", label: "5일" },
  { value: "d20", label: "20일" },
  { value: "d60", label: "60일" },
  { value: "y1", label: "1년" },
];

function useInvestorView(id: WindowId): readonly [InvestorView, (patch: Partial<InvestorView>) => void] {
  const stored = useLayoutStore((s) => {
    const win = s.layout.windows.find((w) => w.id === id);
    return win?.kind === "investors" ? win.view : undefined;
  });
  const view = stored ?? DEFAULT_INVESTOR_VIEW;
  const update = useCallback(
    (patch: Partial<InvestorView>) => {
      useLayoutStore.getState().setInvestorsView(id, { ...view, ...patch });
    },
    [id, view],
  );
  return [view, update];
}

function InvestorsStockBody({
  id,
  code,
  view,
  collapsed,
  onUpdateView,
}: {
  readonly id: WindowId;
  readonly code: SymbolCode;
  readonly view: InvestorView;
  readonly collapsed: boolean;
  readonly onUpdateView: (patch: Partial<InvestorView>) => void;
}) {
  const windowVisible = useWindowVisible();
  const link = useKiwoomLinkStore((s) => s.status);
  const publicMode = isPublicMode();
  const kiwoomBlocked =
    !publicMode &&
    link !== null &&
    (link.state === "noKey" || link.state === "disconnected" || link.state === "failed");

  const data = useInvestorDays(code, view.unit, !kiwoomBlocked, windowVisible);
  const effectiveUnit = data.effectiveViewUnit;

  let body: React.ReactNode;
  if (kiwoomBlocked) {
    body = <FeedConnectGate testId="investors-connect-gate" message={linkUserText(link)} />;
  } else if (data.isPending) {
    body = <Skeleton label="일별 투자자 불러오는 중" shape="row" />;
  } else if (data.isError) {
    const apiErr = data.error instanceof ApiRequestError ? data.error : null;
    if (!publicMode && apiErr?.code === "kiwoom_unavailable") {
      body = <FeedConnectGate testId="investors-connect-gate" message={apiErr.message} />;
    } else {
      body = (
        <div
          className="mw-gate"
          data-testid="investors-error"
          data-error-reason={apiErr?.reason ?? undefined}
          data-retry-at={apiErr?.retryAt ?? undefined}
        >
          <ErrorState
            message={apiErr?.message ?? "일별 투자자 자료를 불러오지 못했습니다"}
            retry={data.refetch}
          />
        </div>
      );
    }
  } else if (data.rows.length === 0) {
    body = (
      <div className="mw-gate" data-testid="investors-empty">
        <HistoryEdgeEmpty edge={NO_SYMBOL_DATA_EDGE} />
      </div>
    );
  } else {
    body = (
      <>
        {data.amountUnsupported && (
          <div className="inv-notice" data-testid="investors-amount-fallback">
            현재 시세 공급원은 금액 단위를 지원하지 않아 수량(주)으로 표시합니다
          </div>
        )}
        <InvestorsFlow code={code} data={data} view={view} windowVisible={windowVisible} onGraph={(graph) => onUpdateView({ graph })} />
      </>
    );
  }

  return (
    <div
      className="mw-frame inv"
      data-testid="investors-window"
      data-symbol={code}
      data-unit={effectiveUnit}
      data-party={view.party}
      data-period={view.period}
    >
      {!collapsed && (
        <WindowToolbar>
          <MarketSymbolName windowId={id} code={code} />
        </WindowToolbar>
      )}
      <WindowToolbar className="inv-tools" trailing={
        <>
          <Segmented<InvestorPeriod> label="기간" variant="plain" size="sm" options={PERIODS} value={view.period} onChange={(period) => onUpdateView({ period })} />
          <InvestorSettings windowId={id} unit={effectiveUnit} sharesOnly={data.amountUnsupported} onUnit={(unit) => onUpdateView({ unit })} />
        </>
      }>
        <Segmented<InvestorParty> label="투자자" variant="plain" size="sm" options={PARTIES} value={view.party} onChange={(party) => onUpdateView({ party })} />
      </WindowToolbar>
      {body}
    </div>
  );
}

export function InvestorsWindow({ id }: { id: WindowId }) {
  const collapsed = useSymbolRowCollapsed(id);
  const code = useLinkedSymbol(id);
  const symbolName = useSymbolInfo(code).data?.name ?? null;
  const [view, updateView] = useInvestorView(id);

  if (code === null || isIndexCode(code)) {
    return (
      <div
        className="mw-frame inv"
        data-testid="investors-window"
        data-symbol={code ?? ""}
        data-unit={view.unit}
        data-party={view.party}
        data-period={view.period}
      >
        {!collapsed && (
          <WindowToolbar>
            <InlineSymbolInput
              windowId={id}
              code={code}
              name={symbolName}
              placeholder="종목 미선택"
              className="mw-head-name"
              testId="market-symbol-name"
            />
          </WindowToolbar>
        )}
        {code === null ? (
          <UnlinkedEmptyState id={id} />
        ) : (
          <div className="mw-gate" data-testid="investors-index-empty">
            <EmptyState title="지수에는 투자자별 자료가 없습니다" />
          </div>
        )}
      </div>
    );
  }

  return (
    <InvestorsStockBody
      key={code}
      id={id}
      code={code}
      view={view}
      collapsed={collapsed}
      onUpdateView={updateView}
    />
  );
}
