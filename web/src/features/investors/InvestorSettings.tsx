import { useRef, useState } from "react";
import type { InvestorViewUnit } from "../../api/generated/InvestorViewUnit";
import type { WindowId } from "../../layout/kinds";
import { CogIcon } from "../../ui/icons";
import { DropChoice, DropRow, SettingsDrop } from "../overlay/SettingsDrop";
import { TextButton } from "../ui/WindowRows";
import { WindowHeadOr } from "../workspace/windowHeadSlot";

const UNITS: readonly { readonly value: InvestorViewUnit; readonly label: string }[] = [
  { value: "eok", label: "억" },
  { value: "million", label: "백만" },
  { value: "shares", label: "주" },
];

export function InvestorSettings({ windowId, unit, sharesOnly, onUnit }: {
  readonly windowId: WindowId;
  readonly unit: InvestorViewUnit;
  readonly sharesOnly: boolean;
  readonly onUnit: (unit: InvestorViewUnit) => void;
}) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  return (
    <WindowHeadOr windowId={windowId} slot="tools">
      <TextButton ref={opener} data-testid="investors-settings-button" aria-label="일별 투자자 설정" expanded={open} title="일별 투자자 설정" onClick={() => setOpen(!open)}>
        <CogIcon size={14} />
      </TextButton>
      {open && (
        <SettingsDrop anchor={opener} label="일별 투자자 설정" testId="investors-settings" size="small" onClose={() => setOpen(false)}>
          <DropRow label="단위">
            <DropChoice<InvestorViewUnit>
              label="단위"
              options={UNITS.map((option) => {
                const disabled = sharesOnly && option.value !== "shares";
                return { ...option, disabled, title: disabled ? "현재 시세 공급원은 수량(주) 단위만 지원합니다" : undefined };
              })}
              value={unit}
              onChange={onUnit}
            />
          </DropRow>
        </SettingsDrop>
      )}
    </WindowHeadOr>
  );
}
