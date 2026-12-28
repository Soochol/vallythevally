import { Attribution } from "../status/attribution";

export const LEGAL_PATHS = {
  terms: "/terms.html",
  communityTerms: "/terms.html#community",
  privacy: "/privacy.html",
} as const;

export const NAVER_UNLINK_NOTE =
  "네이버 로그인 연동은 서버가 토큰을 보관하지 않아 자동으로 해제되지 않습니다. 탈퇴 후 네이버 계정 설정에서 직접 해제할 수 있습니다.";

export function LegalLinksSection() {
  return (
    <section aria-label="약관 및 정책" className="acct-legal">
      <a href={LEGAL_PATHS.terms} target="_blank" rel="noopener noreferrer">이용약관</a>
      <a href={LEGAL_PATHS.privacy} target="_blank" rel="noopener noreferrer">개인정보처리방침</a>
      <Attribution text="Charts by TradingView" className="acct-legal-credit" />
    </section>
  );
}
