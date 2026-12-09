import type { ScaleBaseline } from "./scaleRules";

export const SCALE_BASELINE_FILES = import.meta.glob<ScaleBaseline>(["/src/**/scale-baseline.json", "/src/styles/scale-baseline/*.json"], { import: "default", eager: true });

export const SCALE_BASELINE: ScaleBaseline = Object.assign({}, ...Object.values(SCALE_BASELINE_FILES));
