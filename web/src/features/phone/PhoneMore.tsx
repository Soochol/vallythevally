import { useId } from "react";
import { useNavigate } from "react-router";
import { usePublicMode } from "../../public-mode/serverMode";
import { useSelectionStore } from "../../stores/selection";
import { DialogFrame } from "../dialog/DialogParts";
import { AccumulateIcon, BacktestIcon, CameraIcon, CloseIcon, EtfIcon, FunnelIcon, GearIcon, HeatmapIcon, JournalIcon } from "../icons";
import { type PageId, pathOfPage } from "../page-rail/pages";
import { saveSnapshot } from "../snapshot/saveSnapshot";
import { Attribution } from "../status/attribution";
import { openSystemSettings } from "../system-settings/open";

const MORE_ROW =
  "flex min-h-[52px] w-full items-center gap-3 px-4 text-left text-m text-text hover:bg-hover active:bg-raised aria-[current=page]:font-[600] aria-[current=page]:text-accent aria-pressed:font-[600] aria-pressed:text-accent";

export function PhoneMore({ page }: { page: PageId }) {
  const open = useSelectionStore((s) => s.dialog?.kind === "phone-more");
  return open ? <PhoneMoreSheet page={page} /> : null;
}

function PhoneMoreSheet({ page }: { page: PageId }) {
  const titleId = useId();
  const navigate = useNavigate();
  const publicMode = usePublicMode();
  const phoneTab = useSelectionStore((s) => s.phoneTab);
  const cellId = useSelectionStore((s) => s.activeCell);
  const { closeDialog, setPhoneTab } = useSelectionStore.getState();

  const goPage = (target: Exclude<PageId, "home" | "workspace">) => {
    closeDialog();
    setPhoneTab("chart");
    if (page !== target) navigate(pathOfPage(target));
  };

  const openScreener = () => {
    closeDialog();
    setPhoneTab("screener");
    if (page !== "workspace") navigate(pathOfPage("workspace"));
  };

  const downloadSnapshot = () => {
    closeDialog();
    void saveSnapshot(cellId, "download");
  };

  return (
    <DialogFrame solid panelClassName="dialog-raised" labelledBy={titleId} width="w-[min(420px,calc(100vw-32px))]" onClose={closeDialog}>
      <div className="ui-dialog-head">
        <h2 id={titleId} className="min-w-0 flex-1 truncate text-l font-[600]">더보기</h2>
        <button type="button" className="icon-btn flex-none phone:h-11 phone:w-11" aria-label="더보기 닫기" title="닫기 (Esc)" onClick={closeDialog}>
          <CloseIcon />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto py-1">
        <button type="button" className={MORE_ROW} aria-pressed={page === "workspace" && phoneTab === "screener"} onClick={openScreener}>
          <FunnelIcon size={20} />
          <span>스크리너</span>
        </button>
        <button type="button" className={MORE_ROW} aria-current={page === "heatmap" ? "page" : undefined} onClick={() => goPage("heatmap")}>
          <HeatmapIcon size={20} />
          <span>히트맵</span>
        </button>
        <button type="button" className={MORE_ROW} aria-current={page === "etf" ? "page" : undefined} onClick={() => goPage("etf")}>
          <EtfIcon size={20} />
          <span>ETF</span>
        </button>
        <button type="button" className={MORE_ROW} aria-current={page === "journal" ? "page" : undefined} onClick={() => goPage("journal")}>
          <JournalIcon size={20} />
          <span>매매 복기</span>
        </button>
        <button type="button" className={MORE_ROW} aria-current={page === "backtest" ? "page" : undefined} onClick={() => goPage("backtest")}>
          <BacktestIcon size={20} />
          <span>백테스트</span>
        </button>
        {!publicMode && (
          <button type="button" className={MORE_ROW} aria-current={page === "accumulate" ? "page" : undefined} onClick={() => goPage("accumulate")}>
            <AccumulateIcon size={20} />
            <span>모으기</span>
          </button>
        )}
        <div className="my-1 border-t border-line" />
        <button type="button" className={MORE_ROW} onClick={() => openSystemSettings()}>
          <GearIcon size={20} />
          <span>시스템 설정</span>
        </button>
        {!publicMode && (
          <button type="button" className={MORE_ROW} onClick={downloadSnapshot}>
            <CameraIcon size={20} />
            <span>차트 이미지 내려받기</span>
          </button>
        )}
      </div>
      <div className="flex flex-none items-center justify-between border-t border-line px-4 py-1 text-xs text-text-3">
        <Attribution text="Lightweight Charts™" className="inline-flex min-h-11 items-center text-text-3 underline underline-offset-2" />
      </div>
    </DialogFrame>
  );
}
