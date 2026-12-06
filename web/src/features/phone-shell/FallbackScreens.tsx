import type { RefObject } from "react";
import { AccountMenuSheetPart } from "../account-menu/AccountMenuSheetPart";
import { AccumulateIcon, BacktestIcon, EtfIcon, FunnelIcon, HeatmapIcon, JournalIcon, ProgramIcon } from "../icons";
import { EmptyState } from "../overlay/State";
import type { PageId } from "../page-rail/pages";
import { Attribution } from "../status/attribution";
import { PhoneShellHeader } from "./PhoneShellHeader";

export interface SimpleFallbackProps {
  readonly title: string;
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  readonly onOpenSearch: () => void;
  readonly onBack?: () => void;
}

export function MissingScreenFallback({ title, scrollRef, onOpenSearch, onBack }: SimpleFallbackProps) {
  return (
    <div className="phone-shell-screen">
      <PhoneShellHeader title={title} onOpenSearch={onOpenSearch} onBack={onBack} />
      <div ref={scrollRef} className="phone-shell-scroll">
        <EmptyState kind="none" title="준비 중입니다" />
      </div>
    </div>
  );
}

export interface ExploreFallbackProps {
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  readonly onOpenSearch: () => void;
  readonly onOpenScreener: () => void;
  readonly onOpenFlow: () => void;
  readonly onOpenPage: (page: Exclude<PageId, "home" | "workspace">) => void;
}

export function ExploreFallback({
  scrollRef,
  onOpenSearch,
  onOpenScreener,
  onOpenFlow,
  onOpenPage,
}: ExploreFallbackProps) {
  return (
    <div className="phone-shell-screen">
      <PhoneShellHeader title="탐색" onOpenSearch={onOpenSearch} />
      <div ref={scrollRef} className="phone-shell-scroll">
        <div className="phone-fallback-links" role="group" aria-label="탐색 바로가기">
          <button type="button" className="phone-fallback-row" onClick={onOpenScreener}>
            <FunnelIcon size={20} />
            <span>스크리너</span>
          </button>
          <button type="button" className="phone-fallback-row" onClick={onOpenFlow}>
            <ProgramIcon size={20} />
            <span>수급</span>
          </button>
          <button type="button" className="phone-fallback-row" onClick={() => onOpenPage("heatmap")}>
            <HeatmapIcon size={20} />
            <span>히트맵</span>
          </button>
          <button type="button" className="phone-fallback-row" onClick={() => onOpenPage("etf")}>
            <EtfIcon size={20} />
            <span>ETF</span>
          </button>
        </div>
        <EmptyState kind="none" title="준비 중입니다" />
      </div>
    </div>
  );
}

export interface MeFallbackProps {
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  readonly onOpenSearch: () => void;
  readonly onOpenPage: (page: Exclude<PageId, "home" | "workspace">) => void;
}

export function MeFallback({ scrollRef, onOpenSearch, onOpenPage }: MeFallbackProps) {
  return (
    <div className="phone-shell-screen">
      <PhoneShellHeader title="내 것" onOpenSearch={onOpenSearch} />
      <div ref={scrollRef} className="phone-shell-scroll">
        <AccountMenuSheetPart onDone={() => {}} />
        <div className="phone-fallback-links" role="group" aria-label="내 것 바로가기">
          <button type="button" className="phone-fallback-row" onClick={() => onOpenPage("journal")}>
            <JournalIcon size={20} />
            <span>매매 복기</span>
          </button>
          <button type="button" className="phone-fallback-row" onClick={() => onOpenPage("backtest")}>
            <BacktestIcon size={20} />
            <span>백테스트</span>
          </button>
          <button type="button" className="phone-fallback-row" onClick={() => onOpenPage("accumulate")}>
            <AccumulateIcon size={20} />
            <span>모으기</span>
          </button>
        </div>
        <EmptyState kind="none" title="준비 중입니다" />
        <div className="phone-fallback-foot">
          <Attribution text="Lightweight Charts™" className="inline-flex min-h-11 items-center text-xs text-text-3 underline underline-offset-2" />
        </div>
      </div>
    </div>
  );
}
