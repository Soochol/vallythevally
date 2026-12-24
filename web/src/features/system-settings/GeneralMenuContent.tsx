import { OrderConfirmSection } from "./OrderConfirmSection";
import { ReadOnlyMenuContent } from "./ReadOnlyMenuContent";
import { ScreenTab } from "./ScreenTab";

export function GeneralMenuContent() {
  return (
    <div className="sys-groups">
      <ScreenTab rowsBefore={<OrderConfirmSection />} />
      <ReadOnlyMenuContent menu="general" />
    </div>
  );
}
