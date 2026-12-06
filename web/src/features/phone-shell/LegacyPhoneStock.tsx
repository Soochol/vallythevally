import { useRef, useState } from "react";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import type { CellStatus } from "../../chart/ChartController";
import type { ChartWindowState } from "../../stores/layout";
import { ChartCell } from "../grid/ChartCell";
import { ArrowLeftIcon, CameraIcon, MoreIcon, SearchIcon } from "../icons";
import { Menu } from "../menu/Menu";
import { PeriodChips } from "../phone/PeriodChips";
import { PhoneBook } from "../phone/PhoneBook";
import { PhoneHeader } from "../phone/PhoneHeader";
import { saveSnapshot } from "../snapshot/saveSnapshot";
import { WindowVisibleProvider } from "../workspace/windowVisibility";

export interface LegacyPhoneStockProps {
  readonly active: boolean;
  readonly cell: ChartWindowState;
  readonly info: SymbolInfo | undefined;
  readonly status: CellStatus;
  readonly onStatus: (next: CellStatus) => void;
  readonly onBack: () => void;
  readonly onOpenSearch: () => void;
}

export function LegacyPhoneStock({
  active,
  cell,
  info,
  status,
  onStatus,
  onBack,
  onOpenSearch,
}: LegacyPhoneStockProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);

  return (
    <div className="phone-legacy-stock" data-phone-screen="stock">
      <div className="phone-stock-topbar">
        <button type="button" className="phone-shell-icon-btn" aria-label="뒤로" onClick={onBack}>
          <ArrowLeftIcon size={20} />
        </button>
        <span className="phone-stock-topbar-title">종목</span>
        <button type="button" className="phone-shell-icon-btn" aria-label="종목 검색" onClick={onOpenSearch}>
          <SearchIcon size={20} />
        </button>
        <button
          ref={moreRef}
          type="button"
          className="phone-shell-icon-btn"
          aria-label="종목 더 보기"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((prev) => !prev)}
        >
          <MoreIcon size={20} />
        </button>
        {menuOpen && (
          <Menu
            root={moreRef}
            placement="bottom"
            label="종목 더 보기"
            onClose={() => setMenuOpen(false)}
            items={[
              {
                kind: "action",
                label: "차트 이미지 내려받기",
                icon: <CameraIcon size={16} />,
                onSelect: () => {
                  setMenuOpen(false);
                  void saveSnapshot(cell.id, "download");
                },
              },
            ]}
          />
        )}
      </div>
      <PhoneHeader cell={cell} info={info} status={status} />
      <PeriodChips cell={cell} />
      <main aria-label="칸" className="grid min-h-0 min-w-0 grid-cols-1 grid-rows-1 [grid-area:grid]">
        <WindowVisibleProvider value={active}>
          <ChartCell key={cell.id} cellId={cell.id} status={status} onStatus={onStatus} />
        </WindowVisibleProvider>
      </main>
      <PhoneBook cell={cell} info={info} />
    </div>
  );
}
