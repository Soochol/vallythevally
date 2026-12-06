import type { WindowId } from "../../layout/kinds";

export function PortfolioWindow({ id }: { id: WindowId }) {
  return <div data-testid="portfolio-window" data-window={id} />;
}
