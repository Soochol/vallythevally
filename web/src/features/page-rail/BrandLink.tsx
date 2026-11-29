import { Link } from "react-router";
import { BRAND_WORDMARK, BrandWordmark } from "../brand";
import { BrandIcon } from "../icons";
import { pathOfPage } from "./pages";

export function BrandLink() {
  return (
    <Link to={pathOfPage("home")} className="app-brand" title={`${BRAND_WORDMARK} 랜딩 페이지로 이동`}>
      <BrandIcon />
      <BrandWordmark />
    </Link>
  );
}
