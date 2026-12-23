import { useNavigate } from "react-router";
import { JOURNAL_ANALYTICS_PATH } from "../page-rail/pages";

const STUDIO_PATH = "/journal";

export function JournalTabs({ analytics }: { analytics: boolean }) {
  const navigate = useNavigate();
  return (
    <nav className="jrn-tabs" aria-label="매매 복기 화면">
      <button type="button" data-testid="journal-back-btn" aria-current={analytics ? undefined : "page"} onClick={() => void navigate(STUDIO_PATH)}>
        복기
      </button>
      <button type="button" data-testid="journal-go-analytics" aria-current={analytics ? "page" : undefined} onClick={() => void navigate(JOURNAL_ANALYTICS_PATH)}>
        수익 분석
      </button>
    </nav>
  );
}
