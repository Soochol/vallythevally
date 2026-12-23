import { LEGAL_PATHS } from "../account/LegalLinksSection";
import { BrandWordmark } from "../brand";

export function HomeLegal() {
  return (
    <footer className="home-legal">
      <nav aria-label="약관 및 정책">
        <BrandWordmark className="home-legal-brand" />
        <a href={LEGAL_PATHS.terms} target="_blank" rel="noopener noreferrer">이용약관</a>
        <a href={LEGAL_PATHS.privacy} target="_blank" rel="noopener noreferrer"><strong>개인정보처리방침</strong></a>
      </nav>
      <p>시세·지표·게시물은 참고 자료이며 투자 자문이나 매매 권유가 아닙니다. 투자 판단과 책임은 이용자 본인에게 있습니다. 시세는 늦거나 빠질 수 있습니다.</p>
      <p>증권사 키와 주문은 사용자 PC에서 증권사로 바로 갑니다.</p>
    </footer>
  );
}
