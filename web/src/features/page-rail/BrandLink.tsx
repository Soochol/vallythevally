import { Link } from "react-router";
import { BRAND_WORDMARK, BrandLogo } from "../brand";
import { pathOfPage } from "./pages";

export function BrandLink() {
  return (
    <Link to={pathOfPage("home")} className="app-brand" aria-label={BRAND_WORDMARK} title={`${BRAND_WORDMARK} 랜딩 페이지로 이동`}>
      <BrandLogo />
    </Link>
  );
}
