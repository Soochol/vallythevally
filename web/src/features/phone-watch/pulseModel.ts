export interface PulseQuote {
  readonly code: string;
  readonly name: string;
  readonly changeRate: number;
  readonly tradedMillionWon: number;
}

export interface PulseDot extends PulseQuote {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
}

const MAX_DOTS = 28;
const MIN_RADIUS = 9;
const MAX_RADIUS = 36;
const MIN_RANGE = 3;
const GAP = 3;
const STEP = 3;
const FILL_RATIO = 0.32;

export function pulseLeadOf(quotes: readonly { readonly changeRate: number }[]): string {
  const rose = quotes.filter((quote) => quote.changeRate > 0).length;
  const fell = quotes.filter((quote) => quote.changeRate < 0).length;
  if (rose === 0 && fell === 0) return `${quotes.length}종목이 모두 보합입니다`;
  if (rose === quotes.length) return `${quotes.length}종목이 모두 올랐습니다`;
  if (fell === quotes.length) return `${quotes.length}종목이 모두 내렸습니다`;
  return rose >= fell ? `${quotes.length}종목 가운데 ${rose}종목이 올랐습니다` : `${quotes.length}종목 가운데 ${fell}종목이 내렸습니다`;
}

const nearestFirst = (from: number, low: number, high: number): number[] => {
  const spots: number[] = [];
  for (let offset = 0; from - offset >= low || from + offset <= high; offset += STEP) {
    if (from - offset >= low) spots.push(from - offset);
    if (offset > 0 && from + offset <= high) spots.push(from + offset);
  }
  return spots;
};

export function layoutPulse(quotes: readonly PulseQuote[], width: number, height: number): PulseDot[] {
  if (width <= 0 || height <= 0 || quotes.length === 0) return [];
  const shown = quotes.toSorted((a, b) => b.tradedMillionWon - a.tradedMillionWon).slice(0, MAX_DOTS);
  const mostTraded = Math.max(1, shown[0]!.tradedMillionWon);
  const range = Math.max(MIN_RANGE, ...shown.map((quote) => Math.abs(quote.changeRate)));
  const shares = shown.map((quote) => Math.sqrt(Math.max(0, quote.tradedMillionWon) / mostTraded));
  const fullArea = shares.reduce((sum, share) => sum + Math.PI * (MAX_RADIUS * share) ** 2, 0);
  const largest = MAX_RADIUS * Math.min(1, Math.sqrt((width * height * FILL_RATIO) / Math.max(1, fullArea)));
  const placed: PulseDot[] = [];
  for (const [index, quote] of shown.entries()) {
    const radius = Math.max(MIN_RADIUS, largest * shares[index]!);
    const side = Math.sign(quote.changeRate);
    const low = side > 0 ? width / 2 + 1 : radius;
    const high = side < 0 ? width / 2 - 1 : width - radius;
    const wanted = width / 2 + (side * Math.sqrt(Math.abs(quote.changeRate) / range) * width) / 2;
    const x = Math.max(low, Math.min(high, wanted));
    const rows = nearestFirst(height / 2, radius, height - radius);
    const spots = nearestFirst(x, low, high).flatMap((spotX) => rows.map((spotY) => ({ x: spotX, y: spotY })));
    const free = spots.find((spot) => placed.every((dot) => Math.hypot(dot.x - spot.x, dot.y - spot.y) >= dot.radius + radius + GAP));
    placed.push({ ...quote, radius, ...(free ?? { x, y: height / 2 }) });
  }
  return placed;
}
