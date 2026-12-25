import { type CustomCodeTarget, useCustomIndicatorPanel } from "../../stores/customIndicatorPanel";

export function CodeButton({ target }: { target: CustomCodeTarget | null }) {
  if (!target) return null;
  return <button type="button" className="ia-more phone:hidden" onClick={() => useCustomIndicatorPanel.getState().openCode(target)}>코드 열기</button>;
}
