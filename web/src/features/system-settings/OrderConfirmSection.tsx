import { useId } from "react";
import { useOrderSettings, useUiStore } from "../../stores/ui";
import { CONFIRM_ORDERS_LABEL } from "../../layout/windows/orderSettings";
import { Switch } from "../ui/Switch";

export function OrderConfirmSection() {
  const orderSettings = useOrderSettings();
  const setOrderSettings = useUiStore((s) => s.setOrderSettings);
  const description = useId();
  return (
    <section aria-label={CONFIRM_ORDERS_LABEL} className="sys-section border-t border-line bg-transparent">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-m font-semibold">{CONFIRM_ORDERS_LABEL}</h3>
          <p id={description} className="text-s text-text-2">켜면 주문·정정·취소를 보내기 전에 확인을 묻습니다. 계정에 저장됩니다</p>
        </div>
        <div className="flex-none">
          <Switch ariaLabel={CONFIRM_ORDERS_LABEL} ariaDescribedBy={description} checked={orderSettings.confirmOrders} onChange={(confirmOrders) => setOrderSettings({ ...orderSettings, confirmOrders })} />
        </div>
      </div>
    </section>
  );
}
