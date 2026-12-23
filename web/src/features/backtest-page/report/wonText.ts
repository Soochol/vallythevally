export function wonText(value: number): string {
  const amount = Math.abs(value);
  const sign = value < 0 ? "−" : "+";
  return amount >= 10_000 ? `${sign}${Math.round(amount / 10_000).toLocaleString("ko-KR")}만 원` : `${sign}${Math.round(amount).toLocaleString("ko-KR")}원`;
}
