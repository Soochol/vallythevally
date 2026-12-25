import { useTopbarSlotStore } from "../../stores/topbarSlot";

export function TopbarSlot() {
  const attach = useTopbarSlotStore((s) => s.attach);
  return <div ref={attach} className="page-topbar-slot" />;
}
