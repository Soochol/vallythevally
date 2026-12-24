import { useRealtimeStopsStore } from "../../stores/realtimeStops";
import { openLoginPrompt } from "../../stores/visitorGate";

export function VisitorLimitStatus() {
  const limited = useRealtimeStopsStore((s) => s.confirmed.connectionLimited);
  if (!limited) return null;
  return (
    <span role="status" className="flex flex-none items-center gap-2 text-warning">
      실시간 멈춤 · 방문자 많음
      <button type="button" className="btn btn-sm" onClick={openLoginPrompt}>로그인</button>
    </span>
  );
}
