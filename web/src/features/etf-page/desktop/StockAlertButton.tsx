import { useRef, useState } from "react";
import { DEFAULT_ETF_ALERT_KINDS, type EtfAlertKind, MANY_FUNDS, MAX_ETF_ALERT_STOCKS, setEtfAlertKinds, useEtfAlertsStore } from "../../../stores/etfAlerts";
import { useSelectionStore } from "../../../stores/selection";
import { Popover } from "../../../ui/Popover";
import { PopoverFrame, PopSwitchRow } from "../../overlay/PopoverFrame";

const KIND_ROWS: readonly { kind: EtfAlertKind; label: string }[] = [
  { kind: "added", label: "새로 담은 ETF가 나오면" },
  { kind: "removed", label: "모두 덜어낸 ETF가 나오면" },
  { kind: "many-buying", label: `ETF ${MANY_FUNDS}개 이상이 같은 날 담으면` },
  { kind: "many-selling", label: `ETF ${MANY_FUNDS}개 이상이 같은 날 덜어내면` },
];

export function StockAlertButton({ code, name }: { code: string; name: string }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const kinds = useEtfAlertsStore((s) => s.rules.find((rule) => rule.code === code)?.kinds) ?? [];
  const showToast = useSelectionStore((s) => s.showToast);

  const change = (next: readonly EtfAlertKind[]) => {
    const answer = setEtfAlertKinds({ code, name }, next);
    if (answer === "full") showToast(`ETF 알림은 종목 ${MAX_ETF_ALERT_STOCKS}개까지 받을 수 있습니다`);
    if (answer === "not-saved") showToast("이 브라우저에 알림을 저장하지 못했습니다");
    return answer === "saved";
  };
  const press = () => {
    if (open) setOpen(false);
    else if (kinds.length > 0 || change(DEFAULT_ETF_ALERT_KINDS)) setOpen(true);
  };

  return (
    <>
      <button ref={anchor} type="button" className="btn" aria-haspopup="dialog" aria-expanded={open} onClick={press}>{kinds.length > 0 ? "알림 받는 중" : "알림 받기"}</button>
      {open && (
        <Popover anchor={anchor} solid placement="bottom" role="dialog" aria-label={`${name} ETF 알림`} className="eb-alert-pop" onClose={() => setOpen(false)}>
          <PopoverFrame head={{ title: `${name} 알림`, onClose: () => setOpen(false) }}>
            {KIND_ROWS.map(({ kind, label }) => (
              <PopSwitchRow key={kind} label={label} checked={kinds.includes(kind)} onChange={(on) => change(on ? [...kinds, kind] : kinds.filter((entry) => entry !== kind))} />
            ))}
          </PopoverFrame>
        </Popover>
      )}
    </>
  );
}
