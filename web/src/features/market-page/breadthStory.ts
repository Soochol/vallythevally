import { formatCount } from "./marketFormat";

export function breadthHeadline(rising: number | null, falling: number | null): string | null {
  if (rising === null || falling === null) return null;
  if (rising === falling) return "오른 종목과 내린 종목의 수가 같습니다";
  const [more, less] = falling > rising ? ["내린", "오른"] : ["오른", "내린"];
  return `${more} 종목이 ${less} 종목보다 ${formatCount(Math.abs(falling - rising))}개 많습니다`;
}
