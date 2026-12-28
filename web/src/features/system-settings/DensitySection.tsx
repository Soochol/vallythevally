import { useEffect } from "react";
import { DEFAULT_DENSITY, densityLabel, densitySpec, endDensityPeek, peekDensity } from "../../persist/density";
import { useChosenDensity, useDensity } from "../../stores/ui";
import { setGlobalDensity } from "../workspace/canvasCommands";
import { DensityBars } from "./DensityBars";
import "./screen-tab.css";

export function DensitySection() {
  const chosen = useChosenDensity();
  const shown = useDensity();
  const spec = densitySpec(chosen);
  const metrics = `목록 ${spec.listRowPx}px · 체결·호가 ${spec.tapeRowPx}px · 글자 ${spec.rowFontPx}px`;
  useEffect(() => endDensityPeek, []);

  return (
    <section aria-label="목록 밀도" className="sys-screen-control">
      <div className="sys-screen-title-row">
        <h4>목록 밀도</h4>
        <span data-testid="density-readout">{densityLabel(shown)}</span>
        {chosen !== DEFAULT_DENSITY && (
          <button type="button" className="btn-ghost btn-sm" onClick={() => setGlobalDensity(DEFAULT_DENSITY)}>
            처음 값
          </button>
        )}
      </div>
      <DensityBars label="목록 밀도" value={chosen} valueText={`${spec.label} · ${metrics}`} marked={DEFAULT_DENSITY} onPeek={peekDensity} onPeekEnd={endDensityPeek} onChange={setGlobalDensity} />
    </section>
  );
}
