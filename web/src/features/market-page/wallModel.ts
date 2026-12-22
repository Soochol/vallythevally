import { formatCount } from "./marketFormat";

const BUCKET_EDGES = [-10, -5, -2, -0.5, 0.5, 2, 5, 10] as const;
const DOT_ROOM = 26;
const MIN_COLUMNS = 3;

export const bucketIndexOf = (changeRate: number): number => BUCKET_EDGES.filter((edge) => changeRate >= edge).length;

export interface WallLayout {
  readonly pitch: number;
  readonly columns: number;
  readonly columnWidth: number;
  readonly height: number;
}

const HEAD_ROOM = 28;

export function layoutWall(counts: readonly number[], width: number): WallLayout {
  const pitch = width > 1000 ? 7 : width > 700 ? 6 : 4;
  const columnWidth = width / Math.max(1, counts.length);
  const columns = Math.max(MIN_COLUMNS, Math.floor((columnWidth - DOT_ROOM) / pitch));
  return { pitch, columns, columnWidth, height: Math.ceil(Math.max(1, ...counts) / columns) * pitch + HEAD_ROOM };
}

export function breadthHeadline(rising: number | null, falling: number | null): string | null {
  if (rising === null || falling === null) return null;
  if (rising === falling) return "오른 종목과 내린 종목의 수가 같습니다";
  const [more, less] = falling > rising ? ["내린", "오른"] : ["오른", "내린"];
  return `${more} 종목이 ${less} 종목보다 ${formatCount(Math.abs(falling - rising))}개 많습니다`;
}
