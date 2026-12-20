import type { ReactNode } from "react";
import { Link } from "react-router";
import { useIsOperator } from "../../session/session";
import {
  BacktestIcon,
  DocumentIcon,
  EtfIcon,
  HeatmapIcon,
  JournalIcon,
  MarketIcon,
  SlidersIcon,
  WorkspaceIcon,
} from "../../ui/icons";
import { ImportantNoticeBanner } from "../community/ImportantNoticeBanner";
import { PopularCommunityCard } from "../community/PopularCommunityCard";
import { PageFrame } from "../pages/PageFrame";
import "./homePage.css";

interface HomeShortcut {
  readonly path: string;
  readonly label: string;
  readonly description: string;
  readonly icon: ReactNode;
}

const HOME_SHORTCUTS: readonly HomeShortcut[] = [
  { path: "/market", label: "시장 종합", description: "지수·수급·등락 폭 한눈에 보기", icon: <MarketIcon size={18} /> },
  { path: "/heatmap", label: "히트맵", description: "업종별 시가총액·등락 지도", icon: <HeatmapIcon size={18} /> },
  { path: "/etf", label: "ETF", description: "국내 ETF 자금 흐름과 구성", icon: <EtfIcon size={18} /> },
  { path: "/board", label: "게시판", description: "종목 분석 글과 운영 추천", icon: <DocumentIcon size={18} /> },
  { path: "/journal", label: "매매 복기", description: "체결 내역과 매매 일지 정리", icon: <JournalIcon size={18} /> },
  { path: "/backtest", label: "백테스트", description: "조건 전략 과거 구간 검증", icon: <BacktestIcon size={18} /> },
];

export function HomePage() {
  const isOp = useIsOperator();

  return (
    <PageFrame title="홈">
      <div className="home-page" data-testid="logged-in-home">
        <ImportantNoticeBanner />

        <section className="home-launch-card" aria-label="차트 작업 영역">
          <div className="home-launch-text">
            <h2 className="home-launch-title">차트 작업 영역</h2>
            <p className="home-launch-desc">
              멀티 차트, 호가창, 실시간 체결, 관심종목과 소통 판을 한 화면에서 바로 엽니다.
            </p>
          </div>
          <Link to="/" className="btn-primary btn-lg home-launch-btn">
            <WorkspaceIcon size={18} />
            <span>작업 영역 열기</span>
          </Link>
        </section>

        <section className="home-shortcuts-section" aria-label="페이지 바로가기">
          <h2 className="home-section-title">바로가기</h2>
          <div className="home-shortcuts-grid">
            {HOME_SHORTCUTS.map((item) => (
              <Link key={item.path} to={item.path} className="home-shortcut-card">
                <span className="home-shortcut-icon">{item.icon}</span>
                <div className="home-shortcut-text">
                  <strong className="home-shortcut-label">{item.label}</strong>
                  <span className="home-shortcut-desc">{item.description}</span>
                </div>
              </Link>
            ))}
            {isOp && (
              <Link to="/ops" className="home-shortcut-card">
                <span className="home-shortcut-icon">
                  <SlidersIcon size={18} />
                </span>
                <div className="home-shortcut-text">
                  <strong className="home-shortcut-label">운영</strong>
                  <span className="home-shortcut-desc">서비스 상태, 공지 발송, 신고 검토</span>
                </div>
              </Link>
            )}
          </div>
        </section>

        <PopularCommunityCard />
      </div>
    </PageFrame>
  );
}
