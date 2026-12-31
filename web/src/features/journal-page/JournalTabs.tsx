import { useNavigate } from "react-router";
import { SlidingPlate } from "../overlay/PagePlate";
import { PageFloat } from "../pages/PageDrop";
import { JOURNAL_ANALYTICS_PATH, JOURNAL_PATH, JOURNAL_REVIEW_PATH } from "../page-rail/pages";

export type JournalTab = "studio" | "review" | "analytics";

const TABS: readonly { readonly tab: JournalTab; readonly label: string; readonly path: string; readonly testId: string }[] = [
  { tab: "studio", label: "매매복기", path: JOURNAL_PATH, testId: "journal-back-btn" },
  { tab: "review", label: "복기 분석", path: JOURNAL_REVIEW_PATH, testId: "journal-go-review" },
  { tab: "analytics", label: "수익 분석", path: JOURNAL_ANALYTICS_PATH, testId: "journal-go-analytics" },
];

export const journalTabOf = (pathname: string): JournalTab => TABS.find(({ path }) => path === pathname.replace(/\/+$/, ""))?.tab ?? "studio";

export function JournalTabs({ current }: { readonly current: JournalTab }) {
  const navigate = useNavigate();
  return (
    <PageFloat>
      <nav className="jrn-tabs" aria-label="매매 복기 화면">
        <SlidingPlate />
        {TABS.map(({ tab, label, path, testId }) => (
          <button key={tab} type="button" data-testid={testId} aria-current={tab === current ? "page" : undefined} onClick={() => void navigate(path)}>
            {label}
          </button>
        ))}
      </nav>
    </PageFloat>
  );
}
