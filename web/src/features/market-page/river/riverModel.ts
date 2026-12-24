import type { MarketOverviewSector } from "../../../api/generated/MarketOverviewSector";
import type { MarketOverviewSectorFlow } from "../../../api/generated/MarketOverviewSectorFlow";

export const RIVER_INVESTORS = ["foreign", "institution", "individual", "other"] as const;
export type RiverInvestor = (typeof RIVER_INVESTORS)[number];
const RIVER_SIDES = ["sell", "buy"] as const;
export type RiverSide = (typeof RIVER_SIDES)[number];
export type InvestorAmounts = Readonly<Record<RiverInvestor, number>>;

export const RIVER_INVESTOR_LABEL: Record<RiverInvestor, string> = {
  foreign: "외국인",
  institution: "기관",
  individual: "개인",
  other: "기타법인 등",
};

export const DROP_EOK = 10;

const ROUNDING_NOISE_EOK = 4;
const SMALL_SECTOR_SHARE = 0.012;
const MAX_DROPS = 2_600;
const REST_CODE = "rest";

export interface RiverSector {
  readonly code: string;
  readonly name: string;
  readonly changeRate: number;
  readonly tradeValueEok: number;
  readonly net: InvestorAmounts;
  readonly members: readonly string[];
}

export function withOther(foreign: number, institution: number, individual: number): InvestorAmounts {
  const other = -(foreign + institution + individual);
  return { foreign, institution, individual, other: Math.abs(other) < ROUNDING_NOISE_EOK ? 0 : other };
}

export function riverSectorsOf(sectors: readonly MarketOverviewSector[], flows: readonly MarketOverviewSectorFlow[]): RiverSector[] {
  const flowByCode = new Map(flows.filter((flow) => !flow.wholeMarket).map((flow) => [flow.code, flow]));
  return sectors.flatMap((sector) => {
    const flow = flowByCode.get(sector.code);
    if (flow === undefined || sector.partOf !== null) return [];
    return [
      {
        code: sector.code,
        name: sector.name,
        changeRate: sector.changeRate,
        tradeValueEok: sector.tradeValueEok,
        net: withOther(Number(flow.foreignEok), Number(flow.institutionEok), Number(flow.individualEok)),
        members: [],
      },
    ];
  });
}

const amountOn = (net: InvestorAmounts, investor: RiverInvestor, side: RiverSide): number =>
  Math.max(0, side === "sell" ? -net[investor] : net[investor]);

const totalOn = (net: InvestorAmounts, side: RiverSide): number =>
  RIVER_INVESTORS.reduce((sum, investor) => sum + amountOn(net, investor, side), 0);

export const turnoverOf = (net: InvestorAmounts): number => Math.max(totalOn(net, "sell"), totalOn(net, "buy"));

function sumNet(sectors: readonly RiverSector[]): InvestorAmounts {
  const sum = (investor: RiverInvestor) => sectors.reduce((total, sector) => total + sector.net[investor], 0);
  return { foreign: sum("foreign"), institution: sum("institution"), individual: sum("individual"), other: sum("other") };
}

export function foldSmallSectors(sectors: readonly RiverSector[], maxBlocks = Number.POSITIVE_INFINITY): RiverSector[] {
  const flowing = sectors.filter((sector) => turnoverOf(sector.net) > 0);
  const threshold = flowing.reduce((sum, sector) => sum + turnoverOf(sector.net), 0) * SMALL_SECTOR_SHARE;
  const ranked = flowing.toSorted((a, b) => turnoverOf(b.net) - turnoverOf(a.net));
  const largeCount = ranked.filter((sector) => turnoverOf(sector.net) >= threshold).length;
  const shownCount = largeCount + Math.min(1, ranked.length - largeCount) > maxBlocks ? maxBlocks - 1 : largeCount;
  const large = ranked.slice(0, shownCount);
  const small = ranked.slice(shownCount);
  if (small.length > 1) {
    const tradeValueEok = small.reduce((sum, sector) => sum + sector.tradeValueEok, 0);
    const weighted = small.reduce((sum, sector) => sum + sector.changeRate * sector.tradeValueEok, 0);
    large.push({
      code: REST_CODE,
      name: `그 밖의 ${small.length}개 업종`,
      changeRate: tradeValueEok === 0 ? 0 : weighted / tradeValueEok,
      tradeValueEok,
      net: sumNet(small),
      members: small.map((sector) => sector.name),
    });
  } else {
    large.push(...small);
  }
  return large.toSorted((a, b) => b.changeRate - a.changeRate);
}

export interface RiverBank {
  readonly investor: RiverInvestor;
  readonly side: RiverSide;
  readonly amountEok: number;
  readonly top: number;
  readonly height: number;
}

export interface RiverBlock {
  readonly sector: RiverSector;
  readonly top: number;
  readonly height: number;
  readonly center: number;
}

export interface RiverStream {
  readonly side: RiverSide;
  readonly investor: RiverInvestor;
  readonly block: RiverBlock;
  readonly amountEok: number;
  readonly thickness: number;
  readonly bankTop: number;
  readonly blockTop: number;
}

export interface RiverColumns {
  readonly labelWidth: number;
  readonly bankWidth: number;
  readonly sellBank: number;
  readonly blockLeft: number;
  readonly blockRight: number;
  readonly buyBank: number;
}

export interface RiverLayout {
  readonly width: number;
  readonly height: number;
  readonly pxPerEok: number;
  readonly columns: RiverColumns;
  readonly blocks: readonly RiverBlock[];
  readonly banks: readonly RiverBank[];
  readonly streams: readonly RiverStream[];
}

const BLOCK_MIN_SLOT = 22;
const BLOCK_GAP = 4;
const BLOCK_INSET = 8;
const BANK_MIN_SLOT = 54;
const BANK_PAD = 16;
const SOLVER_STEPS = 50;
const MAX_SLOT_SHARE = 0.75;
const MIN_BLOCKS = 2;

export interface RiverShape {
  readonly labelWidth: number;
  readonly bankWidth: number;
  readonly blockWidth: number;
  readonly blockMinSlot: number;
  readonly bankMinSlot: number;
}

const maxBlocksIn = (height: number, shape: RiverShape): number => Math.max(MIN_BLOCKS, Math.floor(((height - BLOCK_INSET * 2) * MAX_SLOT_SHARE) / (shape.blockMinSlot + BLOCK_GAP)));

const clamp = (min: number, value: number, max: number): number => Math.max(min, Math.min(max, value));

const NARROW_RIVER = 640;

const narrowShape = (width: number): RiverShape => ({
  labelWidth: 68,
  bankWidth: 8,
  blockWidth: clamp(96, width * 0.3, 180),
  blockMinSlot: BLOCK_MIN_SLOT,
  bankMinSlot: BANK_MIN_SLOT,
});

const wideShape = (width: number): RiverShape => ({
  labelWidth: clamp(118, width * 0.095, 168),
  bankWidth: 12,
  blockWidth: clamp(210, width * 0.19, 320),
  blockMinSlot: BLOCK_MIN_SLOT,
  bankMinSlot: BANK_MIN_SLOT,
});

function columnsOf(width: number, { labelWidth, bankWidth, blockWidth }: RiverShape): RiverColumns {
  return {
    labelWidth,
    bankWidth,
    sellBank: labelWidth + bankWidth,
    blockLeft: (width - blockWidth) / 2,
    blockRight: (width + blockWidth) / 2,
    buyBank: width - labelWidth - bankWidth,
  };
}

const bankSlot = (amountEok: number, scale: number, shape: RiverShape): number => Math.max(shape.bankMinSlot, amountEok * scale + BANK_PAD);

function solveScale(sectors: readonly RiverSector[], height: number, shape: RiverShape): number {
  const turnovers = sectors.map((sector) => turnoverOf(sector.net));
  const bankAmounts = RIVER_SIDES.map((side) =>
    RIVER_INVESTORS.map((investor) => sectors.reduce((sum, sector) => sum + amountOn(sector.net, investor, side), 0)).filter((amount) => amount > 0),
  );
  const fits = (scale: number) =>
    turnovers.reduce((sum, eok) => sum + Math.max(shape.blockMinSlot, eok * scale) + BLOCK_GAP, -BLOCK_GAP) <= height - BLOCK_INSET * 2 &&
    bankAmounts.every((amounts) => amounts.reduce((sum, amount) => sum + bankSlot(amount, scale, shape), 0) <= height);
  let low = 0;
  let high = 1;
  while (fits(high) && high < 1_000) high *= 2;
  for (let step = 0; step < SOLVER_STEPS; step += 1) {
    const middle = (low + high) / 2;
    if (fits(middle)) low = middle;
    else high = middle;
  }
  return low;
}

function placeBlocks(sectors: readonly RiverSector[], scale: number, shape: RiverShape): RiverBlock[] {
  let cursor = BLOCK_INSET;
  return sectors.map((sector) => {
    const height = turnoverOf(sector.net) * scale;
    const slot = Math.max(shape.blockMinSlot, height);
    const block: RiverBlock = { sector, height, top: cursor + (slot - height) / 2, center: cursor + slot / 2 };
    cursor += slot + BLOCK_GAP;
    return block;
  });
}

function settleSlots(slots: { start: number; size: number }[], height: number): void {
  let floor = 0;
  for (const slot of slots) {
    slot.start = Math.max(slot.start, floor);
    floor = slot.start + slot.size;
  }
  let ceiling = height;
  for (const slot of slots.toReversed()) {
    slot.start = Math.min(slot.start, ceiling - slot.size);
    ceiling = slot.start;
  }
}

function placeBanks(blocks: readonly RiverBlock[], side: RiverSide, scale: number, height: number, shape: RiverShape): RiverBank[] {
  const weighted = RIVER_INVESTORS.flatMap((investor) => {
    const amountEok = blocks.reduce((sum, block) => sum + amountOn(block.sector.net, investor, side), 0);
    if (amountEok === 0) return [];
    const center = blocks.reduce((sum, block) => sum + amountOn(block.sector.net, investor, side) * block.center, 0) / amountEok;
    const size = bankSlot(amountEok, scale, shape);
    return [{ investor, amountEok, center, size, start: center - size / 2 }];
  }).toSorted((a, b) => a.center - b.center);
  settleSlots(weighted, height);
  return weighted.map(({ investor, amountEok, start, size }) => {
    const thickness = amountEok * scale;
    return { investor, side, amountEok, height: thickness, top: start + (size - thickness) / 2 };
  });
}

function placeStreams(blocks: readonly RiverBlock[], banks: readonly RiverBank[], scale: number): RiverStream[] {
  const bankCursor = new Map(banks.map((bank) => [bank, bank.top]));
  return blocks.flatMap((block) => {
    const blockCursor: Record<RiverSide, number> = { sell: block.top, buy: block.top };
    return banks.flatMap((bank) => {
      const amountEok = amountOn(block.sector.net, bank.investor, bank.side);
      if (amountEok === 0) return [];
      const thickness = amountEok * scale;
      const bankTop = bankCursor.get(bank)!;
      const blockTop = blockCursor[bank.side];
      bankCursor.set(bank, bankTop + thickness);
      blockCursor[bank.side] = blockTop + thickness;
      return [{ side: bank.side, investor: bank.investor, block, amountEok, thickness, bankTop, blockTop }];
    });
  });
}

export function layoutRiver(sectors: readonly RiverSector[], width: number, height: number, shape: RiverShape = width < NARROW_RIVER ? narrowShape(width) : wideShape(width)): RiverLayout | null {
  const folded = foldSmallSectors(sectors, maxBlocksIn(height, shape));
  if (folded.length === 0 || width <= 0 || height <= 0) return null;
  const pxPerEok = solveScale(folded, height, shape);
  const blocks = placeBlocks(folded, pxPerEok, shape);
  const banks = [...placeBanks(blocks, "sell", pxPerEok, height, shape), ...placeBanks(blocks, "buy", pxPerEok, height, shape)];
  return { width, height, pxPerEok, columns: columnsOf(width, shape), blocks, banks, streams: placeStreams(blocks, banks, pxPerEok) };
}

export interface RiverDrop {
  readonly from: RiverStream;
  readonly to: RiverStream;
  readonly startY: number;
  readonly blockY: number;
  readonly endY: number;
  readonly speed: number;
  progress: number;
}

export function eokPerDropOf(layout: RiverLayout): number {
  const total = layout.blocks.reduce((sum, block) => sum + turnoverOf(block.sector.net), 0);
  return Math.max(DROP_EOK, Math.ceil(total / MAX_DROPS));
}

export function seedDrops(layout: RiverLayout, random: () => number): RiverDrop[] {
  const eokPerDrop = eokPerDropOf(layout);
  return layout.blocks.flatMap((block) => {
    const streams = layout.streams.filter((stream) => stream.block === block);
    const count = Math.round(turnoverOf(block.sector.net) / eokPerDrop);
    const at = (side: RiverSide, y: number) =>
      streams.find((stream) => stream.side === side && y >= stream.blockTop && y <= stream.blockTop + stream.thickness);
    return Array.from({ length: count }, (_, index): RiverDrop | null => {
      const blockY = block.top + ((index + random()) / count) * block.height;
      const from = at("sell", blockY);
      const to = at("buy", blockY);
      if (from === undefined || to === undefined) return null;
      return {
        from,
        to,
        blockY,
        startY: from.bankTop + blockY - from.blockTop,
        endY: to.bankTop + blockY - to.blockTop,
        progress: random(),
        speed: 0.052 + random() * 0.03,
      };
    }).filter((drop): drop is RiverDrop => drop !== null);
  });
}

const easeAcross = (u: number): number => 1.5 * u * (1 - u) + u * u * u;
const easeDown = (u: number): number => u * u * (3 - 2 * u);

export function dropPosition({ columns }: RiverLayout, drop: RiverDrop, progress: number): readonly [x: number, y: number] {
  const inflow = columns.blockLeft - columns.sellBank;
  const across = columns.blockRight - columns.blockLeft;
  const outflow = columns.buyBank - columns.blockRight;
  const distance = progress * (inflow + across + outflow);
  if (distance < inflow) {
    const u = distance / inflow;
    return [columns.sellBank + inflow * easeAcross(u), drop.startY + (drop.blockY - drop.startY) * easeDown(u)];
  }
  if (distance < inflow + across) return [columns.blockLeft + distance - inflow, drop.blockY];
  const u = (distance - inflow - across) / outflow;
  return [columns.blockRight + outflow * easeAcross(u), drop.blockY + (drop.endY - drop.blockY) * easeDown(u)];
}

export interface RiverFocus {
  readonly code?: string;
  readonly investor?: RiverInvestor;
  readonly side?: RiverSide;
}

export const sameFocus = (a: RiverFocus | null, b: RiverFocus | null): boolean =>
  a === b || (a !== null && b !== null && a.code === b.code && a.investor === b.investor && a.side === b.side);

export const streamInFocus = (stream: RiverStream, focus: RiverFocus | null): boolean =>
  focus === null ||
  ((focus.code === undefined || stream.block.sector.code === focus.code) &&
    (focus.investor === undefined || (stream.investor === focus.investor && stream.side === focus.side)));

export const focusInLayout = (layout: RiverLayout, focus: RiverFocus): boolean => layout.streams.some((stream) => streamInFocus(stream, focus));

export function dropInFocus(drop: RiverDrop, focus: RiverFocus | null): boolean {
  if (focus === null) return true;
  if (focus.code !== undefined && drop.from.block.sector.code !== focus.code) return false;
  if (focus.investor === undefined) return true;
  return (focus.side === "sell" ? drop.from : drop.to).investor === focus.investor;
}

const HIT_SLACK = 1.5;

export function streamAt(layout: RiverLayout, x: number, y: number): RiverStream | null {
  const { sellBank, blockLeft, blockRight, buyBank } = layout.columns;
  const side: RiverSide | null = x > sellBank && x < blockLeft ? "sell" : x > blockRight && x < buyBank ? "buy" : null;
  if (side === null) return null;
  const share = side === "sell" ? (x - sellBank) / (blockLeft - sellBank) : (buyBank - x) / (buyBank - blockRight);
  let low = 0;
  let high = 1;
  for (let step = 0; step < 18; step += 1) {
    const middle = (low + high) / 2;
    if (easeAcross(middle) < share) low = middle;
    else high = middle;
  }
  const down = easeDown(low);
  return (
    layout.streams.findLast((stream) => {
      if (stream.side !== side) return false;
      const top = stream.bankTop + (stream.blockTop - stream.bankTop) * down;
      return y >= top - HIT_SLACK && y <= top + stream.thickness + HIT_SLACK;
    }) ?? null
  );
}
