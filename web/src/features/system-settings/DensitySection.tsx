import type { CSSProperties } from "react";
import { chooseDensity, DEFAULT_DENSITY, densitySpec } from "../../persist/density";
import { useDensity, useLadderDensity, useOrderSettings, useUiStore } from "../../stores/ui";
import { LadderSpacingField } from "../order/LadderSpacingField";
import { DensitySlider } from "../ui/DensitySlider";
import "./screen-tab.css";

type DensityPreviewStyle = CSSProperties & {
  readonly "--preview-ladder-h": string;
  readonly "--preview-ladder-fs": string;
};

export function DensitySection() {
  const density = useDensity();
  const spec = densitySpec(density);
  const ladderSpec = densitySpec(useLadderDensity());
  const orderSettings = useOrderSettings();
  const setOrderSettings = useUiStore((s) => s.setOrderSettings);
  const previewStyle: DensityPreviewStyle = {
    "--preview-ladder-h": `${ladderSpec.ladderRowPx}px`,
    "--preview-ladder-fs": `var(--fs-row-${ladderSpec.step})`,
  };
  const isDefault = density === DEFAULT_DENSITY;
  const metricsText = `목록 ${spec.listRowPx}px · 체결·호가 ${spec.tapeRowPx}px · 글자 ${spec.rowFontPx}px`;

  return (
    <section aria-label="목록 밀도" className="sys-section border-t border-line bg-transparent">
      <div className="min-w-0">
        <h3 className="text-m font-semibold">목록 밀도</h3>
        <p className="text-s text-text-2">목록·체결·순위 등 시세 목록의 줄 높이와 줄 글자를 고릅니다. 호가창은 아래에서 따를지 정합니다. 설정 창과 메뉴는 최대 밀집·초촘촘·촘촘·보통(여유 이상 동일) 4단계로 함께 조절되며, 위 막대와 창 머리는 바뀌지 않습니다. 목록 밀도는 이 브라우저에, 호가창 설정은 계정에 저장됩니다</p>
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
        <DensitySlider
          label="목록 밀도"
          value={density}
          valueText={`${spec.label} · ${metricsText}`}
          marked={DEFAULT_DENSITY}
          ticksTestId="density-ticks"
          onChange={chooseDensity}
        />
        <p className="sys-density-phone-note">폰은 줄 56px·글자 14px 이상</p>
        <div className="sys-density-ladder" data-testid="density-ladder">
          <LadderSpacingField
            value={orderSettings.ladderDensity}
            title="10호가·호가주문창에 적용"
            onChange={(ladderDensity) => setOrderSettings({ ...orderSettings, ladderDensity })}
          />
        </div>
        <div className="sys-density-preview" data-testid="density-preview" aria-hidden="true" style={previewStyle}>
          <div className="sys-density-preview-row" data-preview-kind="list">
            <span className="sys-density-preview-tag">목록</span>
            <strong className="sys-density-preview-name">삼성전자</strong>
            <span className="sys-density-preview-price">71,200</span>
            <span className="sys-density-preview-badge">+1.42%</span>
          </div>
          <div className="sys-density-preview-row sys-density-preview-ladder" data-preview-kind="ladder" data-ladder-density={ladderSpec.value}>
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
