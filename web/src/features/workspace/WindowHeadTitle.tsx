import type { WindowKind } from "../../layout/kinds";
import { useWindowName, type WindowState } from "../../stores/layout";
import { useSymbolInfo } from "../../api/queries";
import { InlineSymbolInput } from "../market-window/InlineSymbolInput";
import { useLinkedSymbol } from "../market-window/MarketWindowGate";
import { SymbolTags } from "../market-window/SymbolTags";
import { WindowHeadSlotHost } from "./windowHeadSlot";

const SYMBOL_KIND_LABEL: Partial<Record<WindowKind, string>> = {
  book: "10호가",
  order: "호가주문",
  normal_order: "일반주문",
  trades: "체결",
  program: "프로그램 체결",
  brokers: "거래원",
  premarket: "장전 동시호가",
  investors: "일별 투자자",
  news: "뉴스",
};

const TAGGED: ReadonlySet<WindowKind> = new Set<WindowKind>(["book", "order", "normal_order"]);

const BODY_TITLED: ReadonlySet<WindowKind> = new Set<WindowKind>(["chart", "watchlist", "screener"]);

function SymbolTitle({ window, label }: { readonly window: WindowState; readonly label: string | null }) {
  const code = useLinkedSymbol(window.id);
  const info = useSymbolInfo(code).data;
  return (
    <>
      <InlineSymbolInput windowId={window.id} code={code} name={info?.name ?? null} placeholder="종목 미선택" className="window-symbol" testId="window-head-symbol" />
      {label !== null && <span className="window-kind">{label}</span>}
      {TAGGED.has(window.kind) && <span className="window-symbol-tags"><SymbolTags marginRate={info?.marginRate} nxtTraded={info?.nxtEnabled === true} testIdPrefix="window-head-symbol" /></span>}
    </>
  );
}

export function WindowHeadTitle({ window, namedByTab = false }: { readonly window: WindowState; readonly namedByTab?: boolean }) {
  const name = useWindowName(window);
  const label = SYMBOL_KIND_LABEL[window.kind];
  if (label !== undefined) return <SymbolTitle window={window} label={namedByTab ? null : label} />;
  return (
    <>
      {!namedByTab && !BODY_TITLED.has(window.kind) && <span className="window-title">{name}</span>}
      <WindowHeadSlotHost windowId={window.id} slot="title" />
    </>
  );
}
