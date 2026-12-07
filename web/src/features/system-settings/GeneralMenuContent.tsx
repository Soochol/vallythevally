import { DensitySection } from "./DensitySection";
import { ReadOnlyMenuContent } from "./ReadOnlyMenuContent";
import { ThemeSection } from "./ThemeSection";
import { ZoomHintSection } from "./ZoomHintSection";

export function GeneralMenuContent() {
  return (
    <div className="sys-stack">
      <ThemeSection />
      <DensitySection />
      <ZoomHintSection />
      <ReadOnlyMenuContent menu="general" />
    </div>
  );
}
