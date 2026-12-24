import type { SymbolCode } from "../../api/generated/SymbolCode";
import { NXT_UNAVAILABLE } from "../../lib/venue";
import { useVenue } from "../../stores/ui";
import type { WindowId } from "../../layout/kinds";
import { useLinkedSymbol } from "./MarketWindowGate";
import { useShownVenue } from "./useShownVenue";
import { Segmented as UiSegmented } from "../ui/Segmented";

export interface SegmentOption<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly detail?: string;
  readonly ariaLabel?: string;
  readonly testId?: string;
}

export function Segmented<T extends string>({ label, options, value, disabled, className, describedBy, onChange }: { label: string; options: readonly SegmentOption<T>[]; value: T | null; disabled?: readonly T[]; className?: string; describedBy?: string; onChange(value: T): void }) {
  return (
    <UiSegmented
      label={label}
      mode="pressed"
      size="sm"
      variant="plain"
      value={value}
      className={className}
      describedBy={describedBy}
      options={options.map((option) => ({ ...option, disabled: disabled?.includes(option.value) }))}
      onChange={onChange}
    />
  );
}

function SubstitutedBadge({ code }: { code: SymbolCode }) {
  const appVenue = useVenue();
  const shown = useShownVenue(code);
  if (shown === appVenue) return null;
  return <span className="mw-integrated" title={`${NXT_UNAVAILABLE}이라 통합 시세를 보입니다`}>통합</span>;
}

export function IntegratedBadge({ id }: { id: WindowId }) {
  const code = useLinkedSymbol(id);
  return code === null ? null : <SubstitutedBadge code={code} />;
}
