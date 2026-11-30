import type { CSSProperties } from "react";
import {
  chooseDensity,
  DEFAULT_DENSITY,
  DENSITY_SCALE,
  densityFromStep,
  densitySpec,
  MAX_DENSITY_STEP,
  MIN_DENSITY_STEP,
} from "../../persist/density";
import { useDensity } from "../../stores/ui";

type DensitySliderStyle = CSSProperties & {
  readonly "--density-fill": string;
};

type DensityPreviewStyle = CSSProperties & {
  readonly "--preview-ladder-h": string;
};

export function DensitySection() {
  const density = useDensity();
  const spec = densitySpec(density);
  const fillPercent = ((spec.step - MIN_DENSITY_STEP) / (MAX_DENSITY_STEP - MIN_DENSITY_STEP)) * 100;
  const sliderStyle: DensitySliderStyle = { "--density-fill": `${fillPercent}%` };
  const previewStyle: DensityPreviewStyle = { "--preview-ladder-h": `${spec.ladderRowPx}px` };
  const isDefault = density === DEFAULT_DENSITY;
  const metricsText = `목록 ${spec.listRowPx}px · 글자 ${spec.rowFontPx}px · 호가 ${spec.ladderRowPx}px`;

  return (
    <section aria-label="목록 밀도" className="flex flex-col gap-3 border-t border-line bg-transparent py-4">
      <div className="min-w-0">
        <h3 className="text-m font-semibold">목록 밀도</h3>
        <p className="text-s text-text-2">모든 목록과 시세 창의 줄 높이와 줄 글자를 함께 고릅니다. 호가 간격이 '시스템 따름'이면 호가창도 함께 바뀝니다. 이 브라우저에만 저장됩니다</p>
      </div>
      <div className="sys-density-control">
        <div className="sys-density-bar">
          <div className="sys-density-readout" data-testid="density-readout">
            <strong className="sys-density-label">{spec.label}</strong>
            <span className="sys-density-metrics">{metricsText}</span>
          </div>
          <button
            type="button"
            className="btn-ghost btn-sm sys-density-reset"
            disabled={isDefault}
            onClick={() => chooseDensity(DEFAULT_DENSITY)}
          >
            기본값
          </button>
        </div>
        <div className="sys-density-slider" style={sliderStyle}>
          <div className="sys-density-track" aria-hidden="true">
            <div className="sys-density-fill" />
          </div>
          <div className="sys-density-ticks" data-testid="density-ticks" aria-hidden="true">
            {DENSITY_SCALE.map((item) => (
              <span
                key={item.value}
                className="sys-density-tick"
                data-step={item.step}
                data-default={item.value === DEFAULT_DENSITY ? "" : undefined}
                data-passed={item.step <= spec.step ? "" : undefined}
                data-current={item.step === spec.step ? "" : undefined}
              />
            ))}
          </div>
          <input
            type="range"
            className="sys-density-input"
            aria-label="목록 밀도"
            min={MIN_DENSITY_STEP}
            max={MAX_DENSITY_STEP}
            step={1}
            value={spec.step}
            aria-valuetext={`${spec.label} · ${metricsText}`}
            onChange={(event) => chooseDensity(densityFromStep(Number(event.target.value)))}
          />
        </div>
        <div className="sys-density-ends" aria-hidden="true">
          <span>촘촘</span>
          <span>여유</span>
        </div>
        <p className="sys-density-phone-note">폰은 줄 56px·글자 14px 이상</p>
        <div className="sys-density-preview" data-testid="density-preview" aria-hidden="true" style={previewStyle}>
          <div className="sys-density-preview-row" data-preview-kind="list">
            <span className="sys-density-preview-tag">목록</span>
            <strong className="sys-density-preview-name">삼성전자</strong>
            <span className="sys-density-preview-price">71,200</span>
            <span className="sys-density-preview-badge">+1.42%</span>
          </div>
          <div className="sys-density-preview-row sys-density-preview-ladder" data-preview-kind="ladder">
            <span className="sys-density-preview-tag">호가</span>
            <span className="sys-density-preview-qty">4,902</span>
            <strong className="sys-density-preview-mid">71,300</strong>
            <span className="sys-density-preview-qty">15,330</span>
          </div>
        </div>
      </div>
    </section>
  );
}
