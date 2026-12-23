import type { OrderSettings } from "../../layout/windows/orderSettings";
import { useTradeHighlight } from "../../stores/ui";
import { PopGroup, PopToggle, PopToggles } from "../overlay/PopoverFrame";
import { setLadderRate, setLadderSpacing } from "../workspace/canvasCommands";
import { LadderPreview } from "./LadderPreview";
import { LadderSpacingModes, LadderSpacingSteps } from "./LadderSpacingField";

interface Props {
  readonly settings: OrderSettings;
  readonly withAverageDot?: boolean;
  readonly onChange: (settings: OrderSettings) => void;
}

export function LadderSettingsGroup({ settings, withAverageDot = false, onChange }: Props) {
  const highlight = useTradeHighlight();
  return (
    <PopGroup
      label="호가"
      aside={(
        <>
          <span className="pop-row-desc" aria-hidden="true">간격</span>
          <LadderSpacingModes value={settings.ladderDensity} onChange={setLadderSpacing} />
        </>
      )}
    >
      <LadderSpacingSteps value={settings.ladderDensity} onChange={setLadderSpacing} />
      <LadderPreview
        rate={settings.rate}
        divider={settings.divider}
        skipSpreadGap={settings.skipSpreadGap}
        averageDot={withAverageDot && settings.averageDot}
        highlight={highlight.enabled}
      />
      <PopToggles>
        <PopToggle label="등락률" ariaLabel="등락률 표시" checked={settings.rate} onChange={setLadderRate} />
        <PopToggle label="구분선" checked={settings.divider} onChange={(divider) => onChange({ ...settings, divider })} />
        {withAverageDot && <PopToggle label="평단가 점" checked={settings.averageDot} onChange={(averageDot) => onChange({ ...settings, averageDot })} />}
        <PopToggle label="빈 가격 건너뛰기" ariaLabel="호가 사이 빈 가격 건너뛰기" checked={settings.skipSpreadGap} onChange={(skipSpreadGap) => onChange({ ...settings, skipSpreadGap })} />
      </PopToggles>
    </PopGroup>
  );
}
