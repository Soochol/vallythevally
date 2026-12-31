import { WINDOW_KINDS, type WindowKind } from "../../layout/kinds";
import type { WindowState } from "../../stores/layout";
import { useSymbolInfo } from "../../api/queries";
import { InlineSymbolInput } from "../market-window/InlineSymbolInput";
import { useLinkedSymbol } from "../market-window/MarketWindowGate";
import { SymbolTags, symbolTagsText } from "../market-window/SymbolTags";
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

export const BODY_TITLED: ReadonlySet<WindowKind> = new Set<WindowKind>(["chart", "watchlist", "screener", "ranking"]);

function SymbolTitle({ window, label }: { readonly window: WindowState; readonly label: string | null }) {
  const code = useLinkedSymbol(window.id);
  const info = useSymbolInfo(code).data;
  const tagged = TAGGED.has(window.kind) ? info ?? null : null;
  return (
    <>
      <InlineSymbolInput windowId={window.id} code={code} name={info?.name ?? null} hint={tagged === null ? undefined : symbolTagsText(tagged)} placeholder="종목 미선택" className="window-symbol" testId="window-head-symbol" />
      {tagged !== null && <span className="window-symbol-tags"><SymbolTags symbol={tagged} testIdPrefix="window-head-symbol" /></span>}
      {label !== null && <span className="window-kind">{label}</span>}
    </>
  );
}

export function WindowHeadTitle({ window, namedByTab = false }: { readonly window: WindowState; readonly namedByTab?: boolean }) {
  const label = SYMBOL_KIND_LABEL[window.kind];
  if (label !== undefined) return <SymbolTitle window={window} label={namedByTab ? null : label} />;
  return (
    <>
      {!namedByTab && !BODY_TITLED.has(window.kind) && <span className="window-title">{WINDOW_KINDS[window.kind].name}</span>}
      <WindowHeadSlotHost windowId={window.id} slot="title" />
    </>
  );
}
