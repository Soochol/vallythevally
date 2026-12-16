import { useId } from "react";
import { useOrderSettings, useUiStore } from "../../stores/ui";
import { CONFIRM_ORDERS_LABEL } from "../../layout/windows/orderSettings";
import { Switch } from "../ui/Switch";
import "./screen-tab.css";

export function OrderConfirmSection() {
  const orderSettings = useOrderSettings();
  const setOrderSettings = useUiStore((s) => s.setOrderSettings);
  const description = useId();
  return (
    <section aria-label={CONFIRM_ORDERS_LABEL} className="sys-screen-row">
      <div className="sys-screen-row-text">
        <h3>{CONFIRM_ORDERS_LABEL}</h3>
        <p id={description}>켜면 주문·정정·취소를 보내기 전에 확인을 묻습니다. 계정에 저장됩니다</p>
      </div>
      <Switch ariaLabel={CONFIRM_ORDERS_LABEL} ariaDescribedBy={description} checked={orderSettings.confirmOrders} onChange={(confirmOrders) => setOrderSettings({ ...orderSettings, confirmOrders })} />
    </section>
  );
}
