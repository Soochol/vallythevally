interface Props {
  readonly id: string;
  readonly top: number;
  readonly bottom: number;
  readonly zeroY: number;
}

const ZERO_BAND = 1.5;

export function PnlGradients({ id, top, bottom, zeroY }: Props) {
  const shareOf = (y: number): string => `${(Math.min(1, Math.max(0, (y - top + 2) / (bottom - top + 4))) * 100).toFixed(2)}%`;
  const zeroShare = shareOf(zeroY);
  const span = { gradientUnits: "userSpaceOnUse" as const, x1: 0, x2: 0, y1: top - 2, y2: bottom + 2 };
  return (
    <>
      <linearGradient id={`${id}-line`} {...span}>
        <stop offset={shareOf(zeroY - ZERO_BAND)} stopColor="var(--up)" />
        <stop offset={shareOf(zeroY - ZERO_BAND)} stopColor="var(--text-3)" />
        <stop offset={shareOf(zeroY + ZERO_BAND)} stopColor="var(--text-3)" />
        <stop offset={shareOf(zeroY + ZERO_BAND)} stopColor="var(--down)" />
      </linearGradient>
      <linearGradient id={`${id}-area`} {...span}>
        <stop offset="0" stopColor="var(--up)" stopOpacity={0.26} />
        <stop offset={zeroShare} stopColor="var(--up)" stopOpacity={0} />
        <stop offset={zeroShare} stopColor="var(--down)" stopOpacity={0} />
        <stop offset="1" stopColor="var(--down)" stopOpacity={0.26} />
      </linearGradient>
    </>
  );
}
