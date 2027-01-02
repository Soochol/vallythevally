const PIECE_GAP = 2;
const LEAST_PIECE = 4;
const LABEL_GAP = { across: 24, down: 12 } as const;
const LABEL_TOP = { across: 0, down: 11 } as const;
const LEAST_DROP = 12;
const TURN_STEP = 7;
const LINE_GAP = 4;
const TURN_ROOM = 9;
const DOWN_DROP = 28;
const WIDE_PIECE = 14;
const PIECE_INSET = 6;

export type MixDirection = "across" | "down";

export interface MixPiece {
  readonly start: number;
  readonly size: number;
  readonly label: number;
  readonly from: number;
  readonly to: number;
  readonly turn: number | null;
}

export interface MixLayout {
  readonly pieces: readonly MixPiece[];
  readonly drop: number;
}

export const labelRoom = (room: number, count: number): number => Math.floor((room - LABEL_GAP.across * (count - 1)) / count);

export const mixHeight = (labels: readonly number[], least: number): number => Math.max(least, labels.reduce((sum, size) => sum + size, LABEL_GAP.down * (labels.length - 1)));

function pieceSizes(shares: readonly number[], room: number): readonly number[] {
  const whole = shares.reduce((sum, share) => sum + share, 0);
  const inner = room - PIECE_GAP * (shares.length - 1);
  const sizes = shares.map((share) => Math.max(LEAST_PIECE, (share / whole) * inner));
  const excess = sizes.reduce((sum, size) => sum + size, 0) - inner;
  const largest = sizes.indexOf(Math.max(...sizes));
  return sizes.map((size, index) => (index === largest ? size - excess : size));
}

function spread(wanted: readonly number[], sizes: readonly number[], room: number, gap: number): readonly number[] {
  const placed = [...wanted];
  let end = room;
  for (let index = placed.length - 1; index >= 0; index -= 1) {
    placed[index] = Math.min(placed[index]!, end - sizes[index]!);
    end = placed[index]! - gap;
  }
  let start = 0;
  return placed.map((at, index) => {
    const kept = Math.max(at, start);
    start = kept + sizes[index]! + gap;
    return kept;
  });
}

export function layMix(shares: readonly number[], labels: readonly number[], room: number, direction: MixDirection): MixLayout {
  let start = 0;
  const pieces = pieceSizes(shares, room).map((size) => {
    const piece = { start, size };
    start += size + PIECE_GAP;
    return piece;
  });
  const middles = pieces.map(({ start: at, size }) => at + size / 2);
  const wanted = direction === "across" ? middles : pieces.map(({ start: at }) => at);
  const placed = spread(wanted, labels, room, LABEL_GAP[direction]);
  const joined = pieces.map(({ start: at, size }, index) => {
    const to = placed[index]! + LABEL_TOP[direction];
    const from = direction === "across" || size < WIDE_PIECE ? middles[index]! : Math.min(Math.max(to, at + PIECE_INSET), at + size - PIECE_INSET);
    return { from: Math.round(from), to: Math.round(to) };
  });
  const turns = joined.filter(({ from, to }) => from !== to).length;
  const step = direction === "across" ? TURN_STEP : Math.min(TURN_STEP, Math.floor((DOWN_DROP - 2 * LINE_GAP) / Math.max(turns, 1)));
  const first = direction === "across" ? 0 : LINE_GAP;
  let turned = 0;
  const laid = pieces.map((piece, index) => {
    const { from, to } = joined[index]!;
    if (from !== to) turned += 1;
    return { ...piece, label: placed[index]!, from, to, turn: from === to ? null : first + turned * step };
  });
  if (direction === "down") return { pieces: laid, drop: DOWN_DROP };
  return { pieces: laid, drop: turns === 0 ? LEAST_DROP : turns * TURN_STEP + TURN_ROOM };
}

export function guidePath({ from, to, turn }: MixPiece, drop: number, direction: MixDirection): string {
  const [along, away] = direction === "across" ? ["H", "V"] : ["V", "H"];
  const point = direction === "across" ? `${from + 0.5} ${LINE_GAP}` : `${LINE_GAP} ${from + 0.5}`;
  const end = drop + LINE_GAP / 2;
  return turn === null ? `M${point}${away}${end}` : `M${point}${away}${turn + 0.5}${along}${to + 0.5}${away}${end}`;
}
