import { DEFAULT_DENSITY, densitySpec } from "../../persist/density";
import { useDensity } from "../../stores/ui";
import { DensitySlider } from "../ui/DensitySlider";
import { setGlobalDensity } from "../workspace/canvasCommands";
import "./screen-tab.css";

export function DensitySection() {
  const density = useDensity();
  const spec = densitySpec(density);
  const metrics = `목록 ${spec.listRowPx}px · 체결·호가 ${spec.tapeRowPx}px · 글자 ${spec.rowFontPx}px`;

  return (
    <section aria-label="목록 밀도" className="sys-screen-control">
      <div className="sys-screen-title-row">
        <h3>목록 밀도</h3>
        <span data-testid="density-readout">{spec.label}</span>
        {density !== DEFAULT_DENSITY && (
          <button type="button" className="btn-ghost btn-sm" onClick={() => setGlobalDensity(DEFAULT_DENSITY)}>
            처음 값
          </button>
        )}
      </div>
      <DensitySlider label="목록 밀도" value={density} valueText={`${spec.label} · ${metrics}`} marked={DEFAULT_DENSITY} ticksTestId="density-ticks" onChange={setGlobalDensity} />
    </section>
  );
}
