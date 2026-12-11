import { usePublicMode } from "../../public-mode/serverMode";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { useRealtimeStore } from "../../stores/realtime";
import { realtimeFlowing } from "../../api/outage/upstreamOutage";

export function useRealtimeFlowing(): boolean {
  const connection = useRealtimeStore((s) => s.connection);
  const link = useKiwoomLinkStore((s) => s.status);
  const publicMode = usePublicMode();
  return realtimeFlowing(connection, link, publicMode);
}
