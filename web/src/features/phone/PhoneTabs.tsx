import { useNavigate } from "react-router";
import { usePublicMode } from "../../public-mode/serverMode";
import { useSelectionStore } from "../../stores/selection";
import { AccountAvatar } from "../account-menu/AccountAvatar";
import { useAccountMenuView } from "../account-menu/useAccountMenuView";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { systemButtonSentence } from "../system-settings/kiwoomKeys";
import { ChartIcon, ListIcon, MarketIcon, MoreIcon, SearchIcon } from "../icons";
import { type PageId, pathOfPage, phoneMorePagesFor } from "../page-rail/pages";

const TAB_CLASS =
  "flex min-h-12 flex-col items-center justify-center gap-0.5 text-xs text-text-3 aria-[current=page]:text-accent aria-pressed:text-accent aria-expanded:text-accent phone-land:min-h-11";

export function PhoneTabs({ page }: { page: PageId }) {
  const navigate = useNavigate();
  const publicMode = usePublicMode();
  const accountView = useAccountMenuView();
  const link = useKiwoomLinkStore((s) => s.status);
  const dialogKind = useSelectionStore((s) => s.dialog?.kind ?? null);
  const tab = useSelectionStore((s) => s.phoneTab);
  const { openSearch, openPhoneMore, closeDialog, setPhoneTab } = useSelectionStore.getState();

  const searching = dialogKind === "search";
  const moreOpen = dialogKind === "phone-more";
  const modalActive = searching || moreOpen;
  const onWorkspace = page === "workspace";
  const watchActive = onWorkspace && tab === "watch" && !modalActive;
  const screenerActive = onWorkspace && tab === "screener" && !modalActive;
  const chartCurrent = onWorkspace && tab === "chart" && !modalActive;
  const marketCurrent = page === "market" && !modalActive;
  const morePageCurrent = phoneMorePagesFor(publicMode).some((entry) => entry.id === page) && !modalActive;

  const openChart = () => {
    closeDialog();
    setPhoneTab("chart");
    if (!onWorkspace) navigate(pathOfPage("workspace"));
  };

  const openWatch = () => {
    closeDialog();
    setPhoneTab("watch");
    if (!onWorkspace) navigate(pathOfPage("workspace"));
  };

  const openMarket = () => {
    closeDialog();
    setPhoneTab("chart");
    if (page !== "market") navigate(pathOfPage("market"));
  };

  const triggerSearch = () => {
    openSearch(onWorkspace ? "open" : "page");
  };

  const toggleMore = () => {
    if (moreOpen) closeDialog();
    else openPhoneMore();
  };

  return (
    <nav aria-label="휴대폰 탭" className="ui-island mx-auto mb-[calc(var(--safe-bottom)+var(--size-4))] mt-1 hidden w-[min(calc(100%-1.5rem),24rem)] grid-cols-5 rounded-[var(--r-pill)] [grid-area:mtabs] phone:grid phone-land:m-0 phone-land:h-full phone-land:w-full phone-land:grid-cols-1 phone-land:grid-rows-5 phone-land:!rounded-none phone-land:!border-0 phone-land:!border-r phone-land:!border-r-line phone-land:!bg-bg phone-land:pl-[var(--safe-left)]">
      <button type="button" className={TAB_CLASS} aria-current={chartCurrent ? "page" : undefined} onClick={openChart}>
        <ChartIcon size={22} />
        <span className="phone-land:sr-only">차트</span>
      </button>
      <button type="button" className={TAB_CLASS} aria-pressed={watchActive} onClick={openWatch}>
        <ListIcon size={22} />
        <span className="phone-land:sr-only">관심종목</span>
      </button>
      <button type="button" className={TAB_CLASS} aria-current={marketCurrent ? "page" : undefined} onClick={openMarket}>
        <MarketIcon size={22} />
        <span className="phone-land:sr-only">시장</span>
      </button>
      <button type="button" className={TAB_CLASS} aria-pressed={searching} onClick={triggerSearch}>
        <SearchIcon size={22} />
        <span className="phone-land:sr-only">검색</span>
      </button>
      <button type="button" className={TAB_CLASS} aria-haspopup="dialog" aria-expanded={moreOpen} aria-current={morePageCurrent ? "page" : undefined} aria-pressed={screenerActive || undefined} onClick={toggleMore}>
        {accountView === null ? <MoreIcon size={22} /> : <AccountAvatar mark={accountView.trigger.mark} dot={accountView.trigger.dot} size={22} />}
        <span className="phone-land:sr-only">{accountView?.trigger.dot ? `더보기 · ${systemButtonSentence(link)}` : "더보기"}</span>
      </button>
    </nav>
  );
}
