import type { OrderSettings } from "../../layout/windows/orderSettings";
import { endSettingPeek, peekSetting } from "../../stores/settingsPeek";
import { PopToggle } from "../overlay/PopoverFrame";
import { DropPills, DropRow } from "../overlay/SettingsDrop";
import { setLadderRate, setLadderSpacing } from "../workspace/canvasCommands";
import { LadderSpacingField } from "./LadderSpacingField";

interface Props {
  readonly settings: OrderSettings;
  readonly withAverageDot?: boolean;
  readonly onChange: (settings: OrderSettings) => void;
}

type LadderFlag = "rate" | "divider" | "averageDot" | "skipSpreadGap";

const peekLadder = (patch: Partial<OrderSettings>) => peekSetting("ladder", (saved) => ({ ...saved, ...patch }));

const peekFlag = (flag: LadderFlag) => (checked: boolean | null) => {
  if (checked === null) endSettingPeek();
  else peekLadder({ [flag]: checked });
};

export function LadderSettingsGroup({ settings, withAverageDot = false, onChange }: Props) {
  return (
    <>
      <LadderSpacingField
        value={settings.ladderDensity}
        onPeek={(ladderDensity) => (ladderDensity === null ? endSettingPeek() : peekLadder({ ladderDensity }))}
        onChange={setLadderSpacing}
      />
      <DropRow label="호가" name="호가">
        <DropPills>
          <PopToggle label="등락률" ariaLabel="등락률 표시" checked={settings.rate} onPeek={peekFlag("rate")} onChange={setLadderRate} />
          <PopToggle label="구분선" checked={settings.divider} onPeek={peekFlag("divider")} onChange={(divider) => onChange({ ...settings, divider })} />
          {withAverageDot && <PopToggle label="평단가 점" checked={settings.averageDot} onPeek={peekFlag("averageDot")} onChange={(averageDot) => onChange({ ...settings, averageDot })} />}
          <PopToggle label="빈 가격 건너뛰기" ariaLabel="호가 사이 빈 가격 건너뛰기" checked={settings.skipSpreadGap} onPeek={peekFlag("skipSpreadGap")} onChange={(skipSpreadGap) => onChange({ ...settings, skipSpreadGap })} />
        </DropPills>
      </DropRow>
    </>
  );
}
