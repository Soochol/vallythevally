import { Link } from "react-router";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { STOCK_PAGE, stockPagePath } from "./pages";

interface Props {
  readonly code: SymbolCode;
  readonly className: string;
  readonly onOpen?: () => void;
}

export const StockPageLink = ({ code, className, onOpen }: Props) => (
  <Link to={stockPagePath(code)} className={className} data-testid="open-stock-page" onClick={onOpen}>{STOCK_PAGE.label}</Link>
);
