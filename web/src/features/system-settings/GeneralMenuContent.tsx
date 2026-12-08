import { DensitySection } from "./DensitySection";
import { OrderConfirmSection } from "./OrderConfirmSection";
import { ReadOnlyMenuContent } from "./ReadOnlyMenuContent";
import { ThemeSection } from "./ThemeSection";
import { ZoomHintSection } from "./ZoomHintSection";

export function GeneralMenuContent() {
  return (
    <div className="sys-stack">
      <ThemeSection />
      <DensitySection />
      <OrderConfirmSection />
      <ZoomHintSection />
      <ReadOnlyMenuContent menu="general" />
    </div>
  );
}
