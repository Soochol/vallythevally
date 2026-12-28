import type { OrderSettings } from "../../layout/windows/orderSettings";
import { PopToggle } from "../overlay/PopoverFrame";
import { DropPills, DropRow } from "../overlay/SettingsDrop";
import { setLadderRate, setLadderSpacing } from "../workspace/canvasCommands";
import { LadderSpacingField } from "./LadderSpacingField";

interface Props {
  readonly settings: OrderSettings;
  readonly withAverageDot?: boolean;
  readonly onChange: (settings: OrderSettings) => void;
}

export function LadderSettingsGroup({ settings, withAverageDot = false, onChange }: Props) {
  return (
    <>
      <LadderSpacingField value={settings.ladderDensity} onChange={setLadderSpacing} />
      <DropRow label="호가" name="호가">
        <DropPills>
          <PopToggle label="등락률" ariaLabel="등락률 표시" checked={settings.rate} onChange={setLadderRate} />
          <PopToggle label="구분선" checked={settings.divider} onChange={(divider) => onChange({ ...settings, divider })} />
          {withAverageDot && <PopToggle label="평단가 점" checked={settings.averageDot} onChange={(averageDot) => onChange({ ...settings, averageDot })} />}
          <PopToggle label="빈 가격 건너뛰기" ariaLabel="호가 사이 빈 가격 건너뛰기" checked={settings.skipSpreadGap} onChange={(skipSpreadGap) => onChange({ ...settings, skipSpreadGap })} />
        </DropPills>
      </DropRow>
    </>
  );
}
