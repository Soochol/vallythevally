import { openLoginPrompt } from "../../stores/visitorGate";
import { EmptyState } from "../overlay/State";

export function VisitorRealtimeNotice() {
  return <EmptyState title="로그인하면 실시간으로 볼 수 있습니다" action="로그인" onAction={openLoginPrompt} />;
}
