import { LEGAL_PATHS } from "../account/LegalLinksSection";
import "./email-login.css";

export function LegalNotice({ linked }: { readonly linked: boolean }) {
  const link = (href: string, label: string) =>
    linked ? <a href={href} target="_blank" rel="noopener noreferrer" className="el-legal-link">{label}</a> : label;
  return (
    <p className="el-fine">
      계속하면 {link(LEGAL_PATHS.terms, "이용약관")}과 {link(LEGAL_PATHS.privacy, "개인정보처리방침")}에 동의합니다. 처음이면 계정이 만들어집니다. 만 14세 미만은 가입할 수 없습니다.
    </p>
  );
}
