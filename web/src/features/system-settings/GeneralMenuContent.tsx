import { DensitySection } from "./DensitySection";
import { ReadOnlyMenuContent } from "./ReadOnlyMenuContent";
import { ThemeSection } from "./ThemeSection";
import { ZoomHintSection } from "./ZoomHintSection";

export function GeneralMenuContent() {
  return (
    <div className="flex flex-col gap-4">
      <ThemeSection />
      <DensitySection />
      <ZoomHintSection />
      <ReadOnlyMenuContent menu="general" />
    </div>
  );
}
