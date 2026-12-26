import type { ChartMaterial } from "../../../chart/indicators/materials";

const COUNT = 230;
const DAY_SECONDS = 86_400;
const FIRST_DAY = 1_735_689_600;

const WON = 1e8;
const BURST_BAR = COUNT - 45;
const BURST_TIMES = 5;

function materialsOf(t: Float64Array, close: Float64Array, volume: Float64Array, program: Float64Array): Record<ChartMaterial, Float64Array> {
  const wave = (middle: number, height: number, length: number, phase = 0) => t.map((_, i) => middle + height * (Math.sin(i / length + phase) + 0.35 * Math.sin(i / 2.3 + phase * 3)));
  const running = (values: Float64Array) => {
    let total = 0;
    return values.map((value) => (total += value));
  };
  const qty = program.map((value, i) => Math.round(value / close[i]!));
  const flow = (height: number, length: number, phase: number) => wave(0, height, length, phase);
  const broker = flow(42_000, 9, 1).map(Math.round);
  const ask = wave(620_000, 150_000, 11).map(Math.round);
  const bid = wave(540_000, 170_000, 14, 2).map(Math.round);
  return {
    program_net: program,
    program_day: running(program),
    program_qty: qty,
    program_qty_day: running(qty),
    program_share: wave(24, 6, 8),
    foreign_net: flow(310 * WON, 12, 0.4),
    institution_net: flow(220 * WON, 17, 2.2),
    foreign_broker_net: broker,
    foreign_broker_day: running(broker),
    whale_day: running(flow(9 * WON, 15, 0.2)),
    whale_net: flow(9 * WON, 15, 0.2),
    large_day: running(flow(5 * WON, 13, 1.1)),
    mid_day: running(flow(3 * WON, 10, 2.4)),
    retail_day: running(flow(6 * WON, 14, 3.3)),
    trade_speed: wave(14, 5, 6),
    trade_amount: volume.map((value, i) => value * close[i]!),
    buy_ratio: wave(51, 9, 9, 0.7),
    trade_strength: wave(104, 18, 12, 0.7),
    ask_total: ask,
    bid_total: bid,
    ask_total_won: ask.map((value, i) => value * close[i]!),
    bid_total_won: bid.map((value, i) => value * close[i]!),
    revenue: wave(710_000 * WON, 60_000 * WON, 25),
    operating_income: wave(82_000 * WON, 31_000 * WON, 19, 1),
    owner_roe: wave(11, 3, 21, 0.5),
    investing_cash_flow: wave(-140_000 * WON, 40_000 * WON, 16),
    dps: wave(1_400, 120, 40),
    debt_ratio: wave(28, 3, 33),
    kospi: wave(2_600, 90, 31),
    kosdaq: wave(760, 40, 23, 1),
    session: t.map(() => 1),
    vi_count: t.map((_, i) => (i % 37 === 11 ? 1 : 0)),
  };
}

function makeBars() {
  let seed = 77;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const column = () => new Float64Array(COUNT);
  const t = column();
  const open = column();
  const high = column();
  const low = column();
  const close = column();
  const volume = column();
  const program = column();
  let price = 52_000;
  let flow = 0;
  for (let i = 0; i < COUNT; i++) {
    const drift = Math.sin(i / 23) * 0.0055 + 0.0008;
    const move = drift + (random() - 0.5) * 0.034;
    const next = Math.round((price * (1 + move)) / 100) * 100;
    t[i] = FIRST_DAY + i * DAY_SECONDS;
    open[i] = price;
    close[i] = next;
    high[i] = Math.max(price, next) + Math.round(random() * 7) * 100;
    low[i] = Math.min(price, next) - Math.round(random() * 7) * 100;
    volume[i] = Math.round((2.2 + Math.abs(move) * 95 + random() * 1.6) * 1_000_000) * (i === BURST_BAR ? BURST_TIMES : 1);
    flow = flow * 0.8 + drift * 26 + (random() - 0.5) * 0.13;
    program[i] = Math.round(volume[i]! * next * 0.3 * (flow * 0.6 + (random() - 0.5) * 0.1));
    price = next;
  }
  const materials = materialsOf(t, close, volume, program);
  return { t, open, high, low, close, volume, materialNames: Object.keys(materials), materials: Float64Array.from(Object.values(materials).flatMap((values) => Array.from(values))) };
}

export const EXAMPLE_BARS = makeBars();

function weeksOf({ t, open, high, low, close, volume }: ReturnType<typeof makeBars>) {
  const weeks: number[][] = [];
  t.forEach((time, i) => {
    const start = time - (((time / DAY_SECONDS + 3) % 7) * DAY_SECONDS);
    const week = weeks.at(-1);
    if (week?.[0] !== start) weeks.push([start, open[i]!, high[i]!, low[i]!, close[i]!, volume[i]!, Number.NaN]);
    else {
      week[2] = Math.max(week[2]!, high[i]!);
      week[3] = Math.min(week[3]!, low[i]!);
      week[4] = close[i]!;
      week[5]! += volume[i]!;
    }
  });
  return { length: weeks.length, flat: Float64Array.from([0, 1, 2, 3, 4, 5, 6].flatMap((column) => weeks.map((week) => week[column]!))) };
}

export const EXAMPLE_WEEKS = weeksOf(EXAMPLE_BARS);
