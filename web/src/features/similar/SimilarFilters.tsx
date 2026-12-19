import { useRef, useState } from "react";
import type { SimilarDirectionFilter } from "../../api/generated/SimilarDirectionFilter";
import type { SimilarPeriodFilter } from "../../api/generated/SimilarPeriodFilter";
import type { SimilarScopeFilter } from "../../api/generated/SimilarScopeFilter";
import type { SimilarSlopeFilter } from "../../api/generated/SimilarSlopeFilter";
import type { SimilarVolumeFilter } from "../../api/generated/SimilarVolumeFilter";
import type { SimilarWindowFilters } from "../../api/generated/SimilarWindowFilters";
import { countNonDefaultDetailFilters } from "../../stores/similarExplain";
import { ChevronIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { Segmented } from "../ui/Segmented";
import { TextButton } from "../ui/WindowRows";

interface SimilarFiltersProps {
  filters: SimilarWindowFilters;
  disabled?: boolean;
  onChange: (patch: Partial<SimilarWindowFilters>) => void;
}

interface SegOption<T extends string> {
  readonly value: T;
  readonly label: string;
}

const VOL_OPTIONS: readonly SegOption<SimilarVolumeFilter>[] = [
  { value: "off", label: "무시" },
  { value: "similar", label: "비슷하게" },
  { value: "spike", label: "급증 같게" },
];

const SLOPE_OPTIONS: readonly SegOption<SimilarSlopeFilter>[] = [
  { value: "off", label: "무시" },
  { value: "same", label: "같은 방향" },
];

const MATCH_TOGGLE_OPTIONS: readonly SegOption<"off" | "same">[] = [
  { value: "off", label: "무시" },
  { value: "same", label: "같게" },
];

const DIR_OPTIONS: readonly SegOption<SimilarDirectionFilter>[] = [
  { value: "all", label: "모두 같게" },
  { value: "most", label: "80% 이상" },
  { value: "any", label: "상관없음" },
];

const PERIOD_OPTIONS: readonly SegOption<SimilarPeriodFilter>[] = [
  { value: "all", label: "전체" },
  { value: "3y", label: "3년" },
  { value: "1y", label: "1년" },
  { value: "6m", label: "6개월" },
];

const SCOPE_OPTIONS: readonly SegOption<SimilarScopeFilter>[] = [
  { value: "all", label: "전 종목" },
  { value: "market", label: "같은 시장" },
  { value: "self", label: "이 종목만" },
];

function SegRow<T extends string>({
  label,
  value,
  options,
  disabled,
  testIdPrefix,
  onSelect,
}: {
  label: string;
  value: T;
  options: readonly SegOption<T>[];
  disabled?: boolean;
  testIdPrefix: string;
  onSelect: (next: T) => void;
}) {
  return (
    <div className="sim-detail-row">
      <span className="sim-detail-label">{label}</span>
      <Segmented
        label={label}
        mode="pressed"
        variant="plain"
        size="sm"
        disabled={disabled}
        value={value}
        options={options.map((opt) => ({ value: opt.value, label: opt.label, testId: `${testIdPrefix}-${opt.value}` }))}
        onChange={(next) => {
          if (value !== next) onSelect(next);
        }}
      />
    </div>
  );
}

export function SimilarFilters({ filters, disabled, onChange }: SimilarFiltersProps) {
  const [open, setOpen] = useState(false);
  const detailTriggerRef = useRef<HTMLButtonElement>(null);
  const changedCount = countNonDefaultDetailFilters(filters);

  return (
    <div className="sim-filters" data-testid="similar-filters">
      <div className="sim-toggles">
        <TextButton
          data-testid="similar-toggle-align"
          pressed={filters.align}
          disabled={disabled}
          title="사례 끝 봉의 5·20·60 배열이 기준과 같아야 함"
          onClick={() => onChange({ align: !filters.align })}
        >
          이평 배열
        </TextButton>
        <TextButton
          data-testid="similar-toggle-pos"
          pressed={filters.pos}
          disabled={disabled}
          title="봉마다 종가가 5·20선 위·아래인지 같아야 하고 거리도 점수에 넣음"
          onClick={() => onChange({ pos: !filters.pos })}
        >
          이평선 위치
        </TextButton>
        <TextButton
          data-testid="similar-toggle-dtw"
          pressed={filters.dtw}
          disabled={disabled}
          title="한두 봉 늘어나거나 줄어든 같은 모양도 찾음"
          onClick={() => onChange({ dtw: !filters.dtw })}
        >
          시간 신축
        </TextButton>
        <TextButton
          ref={detailTriggerRef}
          className="sim-detail-toggle"
          data-testid="similar-detail-toggle"
          aria-haspopup="dialog"
          expanded={open}
          onClick={() => setOpen((prev) => !prev)}
        >
          <span>조건</span>
          {changedCount > 0 && (
            <span className="win-tag" data-testid="similar-detail-badge">
              {changedCount}
            </span>
          )}
          <ChevronIcon size={12} />
        </TextButton>
      </div>

      {open && (
        <Popover
          solid
          anchor={detailTriggerRef}
          isInside={(target) => detailTriggerRef.current?.contains(target) === true}
          releasesClick={(target) => target instanceof Element && target.closest("button") !== null}
          placement="bottom"
          onClose={() => setOpen(false)}
          className="sim-detail-pop"
          data-testid="similar-detail-panel"
          role="dialog"
          aria-label="상세 조건"
        >
          <PopoverFrame head={{ title: "상세 조건", onClose: () => setOpen(false) }}>
            <div className="sim-detail-panel">
              <SegRow label="거래량" value={filters.vol} options={VOL_OPTIONS} disabled={disabled} testIdPrefix="similar-vol" onSelect={(vol) => onChange({ vol })} />
              <SegRow label="20선 기울기" value={filters.slope} options={SLOPE_OPTIONS} disabled={disabled} testIdPrefix="similar-slope" onSelect={(slope) => onChange({ slope })} />
              <SegRow
                label="60선 기울기"
                value={filters.slope60 ? "same" : "off"}
                options={SLOPE_OPTIONS}
                disabled={disabled}
                testIdPrefix="similar-slope60"
                onSelect={(next) => onChange({ slope60: next === "same" })}
              />
              <SegRow
                label="끝 봉 위치"
                value={filters.barPosition ? "same" : "off"}
                options={MATCH_TOGGLE_OPTIONS}
                disabled={disabled}
                testIdPrefix="similar-barpos"
                onSelect={(next) => onChange({ barPosition: next === "same" })}
              />
              <SegRow label="봉 방향" value={filters.dir} options={DIR_OPTIONS} disabled={disabled} testIdPrefix="similar-dir" onSelect={(dir) => onChange({ dir })} />
              <SegRow label="기간" value={filters.period} options={PERIOD_OPTIONS} disabled={disabled} testIdPrefix="similar-period" onSelect={(period) => onChange({ period })} />
              <SegRow label="범위" value={filters.scope} options={SCOPE_OPTIONS} disabled={disabled} testIdPrefix="similar-scope" onSelect={(scope) => onChange({ scope })} />
            </div>
          </PopoverFrame>
        </Popover>
      )}
    </div>
  );
}
