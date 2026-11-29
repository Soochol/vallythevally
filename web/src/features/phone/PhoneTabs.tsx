import { type PhoneTab, useSelectionStore } from "../../stores/selection";
import { ChartIcon, FunnelIcon, ListIcon, SearchIcon } from "../icons";

export function PhoneTabs() {
  const searching = useSelectionStore((s) => s.dialog?.kind === "search");
  const tab = useSelectionStore((s) => s.phoneTab);
  const { openSearch, closeDialog, setPhoneTab } = useSelectionStore.getState();
  const show = (t: PhoneTab) => {
    closeDialog();
    setPhoneTab(t);
  };
  const cls = "flex min-h-12 flex-col items-center justify-center gap-0.5 text-xs text-text-3 aria-pressed:text-accent phone-land:min-h-11";
  return (
    <nav aria-label="휴대폰 탭" className="ui-island mx-auto mb-[calc(var(--safe-bottom)+var(--size-4))] mt-1 hidden w-[min(calc(100%-1.5rem),22rem)] grid-cols-4 rounded-[var(--r-pill)] [grid-area:mtabs] phone:grid phone-land:m-0 phone-land:h-full phone-land:w-full phone-land:grid-cols-1 phone-land:grid-rows-4 phone-land:!rounded-none phone-land:!border-0 phone-land:!border-r phone-land:!border-r-line phone-land:!bg-bg phone-land:pl-[var(--safe-left)]">
      <button type="button" className={cls} aria-pressed={!searching && tab === "chart"} onClick={() => show("chart")}>
        <ChartIcon size={22} />
        <span className="phone-land:sr-only">차트</span>
      </button>
      <button type="button" className={cls} aria-pressed={!searching && tab === "watch"} onClick={() => show("watch")}>
        <ListIcon size={22} />
        <span className="phone-land:sr-only">관심종목</span>
      </button>
      <button type="button" className={cls} aria-pressed={!searching && tab === "screener"} onClick={() => show("screener")}>
        <FunnelIcon size={22} />
        <span className="phone-land:sr-only">스크리너</span>
      </button>
      <button type="button" className={cls} aria-pressed={searching} onClick={() => openSearch()}>
        <SearchIcon size={22} />
        <span className="phone-land:sr-only">검색</span>
      </button>
    </nav>
  );
}
