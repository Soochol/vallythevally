export interface ArrayShape {
  readonly cols: number;
  readonly rows: number;
}

export interface ArrayScrollAxes {
  readonly horizontal: boolean;
  readonly vertical: boolean;
}

export function arrayNote(hidden: string | null, axes: ArrayScrollAxes): string {
  if (hidden !== null) return `${hidden}이 가려집니다. 다시 늘리면 돌아옵니다.`;
  if (axes.horizontal && axes.vertical) return "지금 창 크기에서는 가로와 세로로 스크롤합니다.";
  if (axes.horizontal) return "지금 창 크기에서는 가로로 스크롤합니다.";
  if (axes.vertical) return "지금 창 크기에서는 세로로 스크롤합니다.";
  return "지금 창에 다 들어갑니다.";
}
