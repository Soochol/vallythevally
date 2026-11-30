import { FRESH_WALL_WINDOW_MAX, FRESH_WALL_WINDOW_MIN, isFreshWall, isTechnical, isTickCvd, type IndicatorSpec, type Validate } from "./kinds";
import init, { validateSpec, type SpecValidation } from "../../wasm/indicators/indicators.js";
import wasmUrl from "../../wasm/indicators/indicators_bg.wasm?url";

let ready: Promise<Validate> | null = null;

export function validateNonTechnicalSpec(spec: IndicatorSpec): SpecValidation {
  if (isTickCvd(spec) && !spec.showWhale && !spec.showLarge && !spec.showMid && !spec.showRetail) {
    return { ok: false, errors: [{ field: "", message: "최소 1개 계층을 선택해야 합니다." }] };
  }
  if (isFreshWall(spec)) {
    if (!Number.isInteger(spec.windowMin) || spec.windowMin < FRESH_WALL_WINDOW_MIN || spec.windowMin > FRESH_WALL_WINDOW_MAX) {
      return { ok: false, errors: [{ field: "windowMin", message: `기준창은 ${FRESH_WALL_WINDOW_MIN}~${FRESH_WALL_WINDOW_MAX}분 사이 정수입니다.` }] };
    }
    if (!spec.showAsk && !spec.showBid) {
      return { ok: false, errors: [{ field: "", message: "매도벽과 매수벽 가운데 하나는 표시해야 합니다." }] };
    }
  }
  return { ok: true };
}

export function loadValidator(): Promise<Validate> {
  ready ??= init({ module_or_path: wasmUrl }).then(
    () => (spec: IndicatorSpec) => (isTechnical(spec) ? validateSpec(JSON.stringify(spec)) : validateNonTechnicalSpec(spec)),
  );
  return ready;
}
