import { Navigate, useLocation } from "react-router";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { pathOfPage } from "../page-rail/pages";
import { PhoneMarketView } from "./PhoneMarketView";
import "./marketPage.css";

export function MarketPage() {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const { search } = useLocation();
  if (desktop) return <Navigate to={{ pathname: pathOfPage("home"), search }} replace />;
  return <PhoneMarketView />;
}
