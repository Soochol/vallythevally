import { useState } from "react";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { useActionKeys, useUiStore } from "../../stores/ui";
import { resetProgress } from "../moment-help/progress";
import { TipLine } from "../moment-help/TipLine";
import { spokenTip, TIPS } from "../moment-help/tips";
import { Switch } from "../ui/Switch";
import { SettingsGroup } from "./SettingsGroup";
import "./screen-tab.css";

export function HelpTipsSection() {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const on = useUiStore((s) => s.prefs.helpTips);
  const setOn = useUiStore((s) => s.setHelpTips);
  const keys = useActionKeys();
  const [listed, setListed] = useState(false);
  const [restarted, setRestarted] = useState(false);
  if (!desktop) return null;
  const restart = () => {
    resetProgress();
    setRestarted(true);
  };
  return (
    <SettingsGroup title="도움말">
      <section aria-label="쓰는 중에 알려 주기" className="sys-screen-row">
        <div className="sys-screen-row-text">
          <h4>쓰는 중에 알려 주기</h4>
          <p>더 쉬운 방법이 있을 때 그 자리에서 한 줄로 알려 드립니다</p>
        </div>
        <Switch checked={on} ariaLabel="쓰는 중에 알려 주기" onChange={setOn} />
      </section>
      <div className="sys-tips-actions">
        <button type="button" className="btn btn-sm" aria-expanded={listed} onClick={() => setListed(!listed)}>{listed ? "접기" : "모두 보기"}</button>
        <button type="button" className="btn btn-sm" disabled={restarted} onClick={restart}>{restarted ? "처음으로 돌림" : "처음부터 다시"}</button>
      </div>
      {listed && (
        <ul className="sys-tips" aria-label="도움말 목록">
          {TIPS.map((tip) => {
            const words = spokenTip(tip, keys);
            return words && (
              <li key={tip.id}>
                <span className="sys-tips-when">{tip.when}</span>
                <TipLine words={words} />
              </li>
            );
          })}
        </ul>
      )}
    </SettingsGroup>
  );
}
