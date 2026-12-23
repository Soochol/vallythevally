import type { ConnectionTone } from "../status/connectionView";

export function AccountCountMark({ count, tone, valueId }: { count: number; tone: ConnectionTone; valueId: string }) {
  return (
    <>
      {count > 0 && <span id={valueId} aria-hidden="true" className="sys-nav-value">계좌 {count}개</span>}
      <span aria-hidden="true" className="conn-dot" data-tone={tone} />
    </>
  );
}
