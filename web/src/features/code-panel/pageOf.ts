import type { CodeTarget } from "../../stores/codePanel";
import type { PageId } from "../page-rail/pages";

const PAGE_OF: Record<CodeTarget["kind"], PageId> = {
  builtin: "workspace",
  mine: "workspace",
  new: "workspace",
  condition: "workspace",
  strategy: "backtest",
};

export const pageOf = (target: CodeTarget): PageId => PAGE_OF[target.kind];
