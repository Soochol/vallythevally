import { subject } from "../../lib/josa";

export interface ArrayShape {
  readonly cols: number;
  readonly rows: number;
}

export interface ArrayScrollAxes {
  readonly horizontal: boolean;
  readonly vertical: boolean;
}

export type WindowGrowth = "widen" | "grow";

export function arrayNote(hidden: string | null, axes: ArrayScrollAxes, growth: WindowGrowth): string {
  if (hidden !== null) return `${subject(hidden)} 가려집니다. 다시 늘리면 돌아옵니다.`;
  if (growth === "widen") {
    if (axes.horizontal && axes.vertical) return "창이 필요한 폭으로 넓어지고 세로로 스크롤합니다.";
    if (axes.horizontal) return "창이 필요한 폭으로 넓어집니다.";
  } else {
    if (axes.horizontal && axes.vertical) return "창이 화면만큼 커지고 가로와 세로로 스크롤합니다.";
    if (axes.horizontal) return "창이 화면만큼 커지고 가로로 스크롤합니다.";
    if (axes.vertical) return "창이 화면만큼 커지고 세로로 스크롤합니다.";
    return "창이 배열에 맞게 커집니다.";
  }
  if (axes.vertical) return "지금 창 크기에서는 세로로 스크롤합니다.";
  return "지금 창에 다 들어갑니다.";
}
