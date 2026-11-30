import { Link } from "react-router";
import { usePublicMode } from "../../public-mode/serverMode";
import { SHORTCUT_PAGES, visibleShortcutPages } from "../page-rail/pages";
import "./pageShortcuts.css";

const SUMMARIES: Record<(typeof SHORTCUT_PAGES)[number]["id"], string> = {
  market: "지수와 수급, 업종, 거래대금을 한 화면에서 봅니다.",
  heatmap: "내가 고른 테마를 등락률 타일 지도로 봅니다.",
  etf: "ETF가 담은 종목과 겹침을 살펴봅니다.",
  journal: "체결 내역의 MFE·MAE와 포렌식 진단을 모아 복기합니다.",
  backtest: "파이썬 문법으로 쓴 전략을 전 종목 과거 봉에 돌려 봅니다.",
  accumulate: "정한 날, 정한 만큼 국내 주식·ETF를 자동으로 모읍니다.",
};

export function PageShortcuts() {
  const publicMode = usePublicMode();
  return (
    <section aria-label="페이지 바로가기" className="landing-shortcuts-wrap">
      <ul className="landing-shortcuts">
        {visibleShortcutPages(publicMode).map(({ id, path, label }) => (
          <li key={id}>
            <Link to={path} className="landing-shortcut">
              <strong>{label}</strong>
              <span>{SUMMARIES[id]}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
