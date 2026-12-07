export const LEGAL_PATHS = {
  terms: "/terms.html",
  privacy: "/privacy.html",
} as const;

export const NAVER_UNLINK_NOTE =
  "네이버 로그인 연동은 서버가 토큰을 보관하지 않아 자동으로 해제되지 않습니다. 탈퇴 후 네이버 계정 설정에서 직접 해제할 수 있습니다.";

export function LegalLinksSection() {
  return (
    <section aria-label="약관 및 정책" className="sys-section border-t border-line">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-m">
        <a
          href={LEGAL_PATHS.terms}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-8 items-center text-text-2 underline underline-offset-4 hover:text-text phone:min-h-[var(--touch-min)]"
        >
          이용약관
        </a>
        <a
          href={LEGAL_PATHS.privacy}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-8 items-center text-text-2 underline underline-offset-4 hover:text-text phone:min-h-[var(--touch-min)]"
        >
          개인정보처리방침
        </a>
      </div>
    </section>
  );
}
