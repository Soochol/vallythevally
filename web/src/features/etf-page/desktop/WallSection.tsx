import { useMemo, useState } from "react";
import type { EtfFundSummary } from "../../../api/generated/EtfFundSummary";
import { EmptyState, ErrorState, Skeleton } from "../../overlay/State";
import { Chip } from "../../ui/Chip";
import { Segmented, type SegmentedOption } from "../../ui/Segmented";
import { BlockWall } from "./BlockWall";
import type { MoveWindow } from "./desktopUrl";
import { PageBlock } from "./PageBlock";
import { StockPanel } from "./StockPanel";
import { busiestFunds, changedHoldings, type FundActivity, fundActivityOf, netFunds, type StockMoves } from "./stockMoves";
import { TableDialog, type TableRow } from "./TableDialog";
import { useStockMoves } from "./useStockMoves";
import { mostMoved, wallHeadline, wallLead } from "./wallStory";

const BUSY_FUNDS = 7;
const MIN_FUNDS_IN_TABLE = 2;
const WALL_SKELETON_HEIGHT = 480;

const WINDOW_OPTIONS: readonly SegmentedOption<MoveWindow>[] = [
  { value: "5", label: "5일" },
  { value: "20", label: "20일" },
];

function tableRows(stocks: readonly StockMoves[]): TableRow[] {
  return stocks
    .filter((stock) => stock.bought.length + stock.sold.length >= MIN_FUNDS_IN_TABLE)
    .toSorted((a, b) => netFunds(b) - netFunds(a) || b.bought.length - a.bought.length)
    .map((stock) => ({
      key: stock.code,
      name: stock.name,
      cells: [
        { text: stock.bought.length, tone: stock.bought.length > 0 ? "up" : "flat" },
        { text: stock.bought.filter((move) => move.kind === "added").length },
        { text: stock.sold.length, tone: stock.sold.length > 0 ? "down" : "flat" },
        { text: stock.sold.filter((move) => move.kind === "removed").length },
      ],
    }));
}

function FundNote({ activity, window, pinned, onOpenFund }: { activity: FundActivity | null; window: MoveWindow; pinned: boolean; onOpenFund: ((code: string) => void) | null }) {
  if (activity === null) return <p className="eb-note">블록 하나가 ETF 하나입니다. 블록에 올리면 그 ETF가 다른 종목에서 무엇을 했는지 함께 켜집니다.</p>;
  return (
    <p className="eb-note">
      <span>
        <b>{activity.name}</b>: 최근 {window}일 동안 <span data-tone="up">{activity.bought}종목을 담고</span> <span data-tone="down">{activity.sold}종목을 덜어냈습니다</span>
      </span>
      {pinned && onOpenFund !== null && <button type="button" className="btn" onClick={() => onOpenFund(activity.code)}>이 ETF 열기</button>}
    </p>
  );
}

export function WallSection({
  pageWidth,
  funds,
  window,
  selectedStock,
  startAtStock,
  onWindow,
  onSelectStock,
  onOpenFund,
}: {
  pageWidth: number;
  funds: readonly EtfFundSummary[];
  window: MoveWindow;
  selectedStock: string | null;
  startAtStock: boolean;
  onWindow: (next: MoveWindow) => void;
  onSelectStock: (code: string) => void;
  onOpenFund: (code: string) => void;
}) {
  const moves = useStockMoves(window === "20" ? 20 : 5, "active");
  const [pinnedFund, setPinnedFund] = useState<string | null>(null);
  const [hoveredFund, setHoveredFund] = useState<string | null>(null);
  const [tableOpen, setTableOpen] = useState(false);
  const stocks = moves.state === "ready" ? moves.stocks : null;
  const activity = useMemo(() => fundActivityOf(stocks ?? []), [stocks]);
  const busy = useMemo(() => busiestFunds(activity, BUSY_FUNDS), [activity]);
  const litFund = hoveredFund ?? pinnedFund;
  const shownStock = selectedStock ?? (stocks === null ? null : ((mostMoved(stocks, "bought") ?? mostMoved(stocks, "sold"))?.code ?? null));
  const canOpen = pinnedFund !== null && funds.some((fund) => fund.code === pinnedFund);

  const notes = (
    <>
      <div className="eb-busy" role="group" aria-label="많이 바꾼 ETF">
        <span className="eb-busy-label">많이 바꾼 ETF</span>
        {busy.map((fund) => (
          <Chip key={fund.code} size="sm" pressed={pinnedFund === fund.code} onPressedChange={(next) => setPinnedFund(next ? fund.code : null)}>
            {fund.name} <span className="eb-count">{changedHoldings(fund)}</span>
          </Chip>
        ))}
      </div>
      <FundNote activity={litFund === null ? null : (activity.get(litFund) ?? null)} window={window} pinned={pinnedFund !== null && litFund === pinnedFund} onOpenFund={canOpen ? onOpenFund : null} />
    </>
  );

  const wall = (() => {
    if (moves.state === "pending") return <Skeleton label="ETF 구성 변화를 불러오는 중" shape="chart" minHeight={WALL_SKELETON_HEIGHT} />;
    if (moves.state === "failed") return <ErrorState message="ETF 구성 변화를 받지 못했습니다" retry={moves.retry} />;
    if (moves.state === "too-few-days") return <EmptyState kind="waiting" title="구성을 비교할 이틀치 자료를 기다리는 중입니다" />;
    if (moves.stocks.length === 0) return <EmptyState title="이 기간에 비중을 바꾼 액티브 ETF가 없습니다" />;
    return <BlockWall stocks={moves.stocks} width={pageWidth} selectedStock={shownStock} litFund={litFund} notes={notes} onSelectStock={onSelectStock} onHoverFund={setHoveredFund} />;
  })();

  return (
    <PageBlock
      name="담은 종목과 덜어낸 종목"
      title={(stocks === null ? null : wallHeadline(stocks)) ?? "담은 종목과 덜어낸 종목"}
      lead={moves.state === "ready" && moves.stocks.length > 0 ? wallLead(moves.stocks, moves.period) : undefined}
      actions={
        <>
          <Segmented
            label="구성 비교 기간"
            mode="pressed"
            options={WINDOW_OPTIONS}
            value={window}
            onChange={(next) => {
              setPinnedFund(null);
              onWindow(next);
            }}
          />
          <button type="button" className="btn" disabled={stocks === null || stocks.length === 0} onClick={() => setTableOpen(true)}>표로 보기</button>
        </>
      }
    >
      {wall}
      {shownStock !== null && (
        <StockPanel
          code={shownStock}
          moves={stocks?.find((stock) => stock.code === shownStock) ?? null}
          window={window}
          funds={funds}
          startHere={startAtStock && moves.state !== "pending"}
          onOpenFund={onOpenFund}
        />
      )}
      {tableOpen && stocks !== null && (
        <TableDialog
          title="종목마다 담은 ETF와 덜어낸 ETF"
          columns={["종목", "담은 ETF", "새로 담음", "덜어낸 ETF", "모두 덜어냄"]}
          rows={tableRows(stocks)}
          onClose={() => setTableOpen(false)}
        />
      )}
    </PageBlock>
  );
}
