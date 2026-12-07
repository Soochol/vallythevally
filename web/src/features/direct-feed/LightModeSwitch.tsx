import { useSyncExternalStore } from "react";
import { lightMode } from "../../feed/direct/lightMode";
import { Switch } from "../ui/Switch";
import { LIGHT_HINT, LIGHT_LABEL } from "./copy";

export function LightModeSwitch() {
  const on = useSyncExternalStore(lightMode.subscribe, lightMode.on, () => false);
  return (
    <section aria-label={LIGHT_LABEL} className="flex items-start justify-between gap-3 border-t border-line pt-3" data-testid="direct-light-mode">
      <div className="min-w-0">
        <h3 className="text-m font-semibold">{LIGHT_LABEL}</h3>
        <p className="text-s text-text-2">{LIGHT_HINT}</p>
      </div>
      <Switch checked={on} onChange={(next) => lightMode.set(next)} ariaLabel={LIGHT_LABEL} testId="direct-light-mode-switch" />
    </section>
  );
}
