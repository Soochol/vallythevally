import type { ReactNode } from "react";
import { opensAsCode } from "../../chart/indicators/kinds";
import type { IndicatorConfig } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import { requestCode } from "../code-panel/requestCode";

export function CodeButton({ chart, config, className = "ia-more", children = "코드 열기" }: { chart: WindowId; config: Pick<IndicatorConfig, "id" | "spec">; className?: string; children?: ReactNode }) {
  if (config.spec.kind !== "custom" && !opensAsCode(config.spec)) return null;
  return <button type="button" className={`${className} phone:hidden`} aria-label="코드 열기" onClick={() => void requestCode({ from: "chart", chart, code: { configId: config.id } })}>{children}</button>;
}
