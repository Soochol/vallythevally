import { OrderConfirmSection } from "./OrderConfirmSection";
import { ReadOnlyMenuContent } from "./ReadOnlyMenuContent";
import { ScreenTab } from "./ScreenTab";

export function GeneralMenuContent() {
  return (
    <div className="sys-stack">
      <ScreenTab rowsBefore={<OrderConfirmSection />} />
      <ReadOnlyMenuContent menu="general" />
    </div>
  );
}
