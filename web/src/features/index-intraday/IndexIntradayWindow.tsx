import type { WindowId } from "../../layout/kinds";

export function IndexIntradayWindow({ id }: { id: WindowId }) {
  return <div className="flex h-full w-full flex-col bg-surface" data-index-intraday-window={id} />;
}
