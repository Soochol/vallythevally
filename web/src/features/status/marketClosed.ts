import { useServerModeStore } from "../../public-mode/serverMode";
import { useRealtimeStore } from "../../stores/realtime";

export { isWeekendKst } from "../../lib/marketSession";

export function useMarketClosedToday(): boolean {
  const liveClosed = useRealtimeStore(
    (s) => s.connection.socket === "open" && s.connection.status.marketClosedToday === true,
  );
  const modeClosed = useServerModeStore((s) => s.marketClosedToday);
  return liveClosed || modeClosed;
}
