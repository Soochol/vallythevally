import type { TradingHolding } from "../../api/generated/TradingHolding";
import type { AccountView } from "./accounts";

export interface HoldingOwner {
  readonly ref: string;
  readonly alias: string;
  readonly quantity: number;
  readonly appOnly: boolean;
}

export interface FoldedHolding {
  readonly code: string;
  readonly name: string;
  readonly quantity: number;
  readonly cost: number;
  readonly averagePrice: number;
  readonly reportedPrice: number;
  readonly owners: readonly HoldingOwner[];
}

export interface PricedHolding {
  readonly currentPrice: number;
  readonly evaluation: number;
  readonly profit: number;
  readonly profitRateCenti: number | null;
}

interface Building {
  code: string;
  name: string;
  quantity: number;
  cost: number;
  reportedPrice: number;
  reportedQuantity: number;
  owners: HoldingOwner[];
}

const heldRows = (view: AccountView): readonly TradingHolding[] => (view.balance === null ? [] : [...view.balance.holdings, ...view.balance.creditHoldings]);

export function foldHoldings(accounts: readonly AccountView[]): FoldedHolding[] {
  const byCode = new Map<string, Building>();
  for (const view of accounts) {
    for (const holding of heldRows(view)) {
      if (holding.quantity <= 0) continue;
      let building = byCode.get(holding.code);
      if (building === undefined) {
        building = { code: holding.code, name: holding.name, quantity: 0, cost: 0, reportedPrice: holding.currentPrice, reportedQuantity: 0, owners: [] };
        byCode.set(holding.code, building);
      }
      building.quantity += holding.quantity;
      building.cost += holding.averagePrice * holding.quantity;
      if (holding.quantity > building.reportedQuantity && holding.currentPrice > 0) {
        building.reportedQuantity = holding.quantity;
        building.reportedPrice = holding.currentPrice;
      }
      const owner = building.owners.find((item) => item.ref === view.ref);
      if (owner === undefined) building.owners.push({ ref: view.ref, alias: view.alias, quantity: holding.quantity, appOnly: view.appOnly });
      else building.owners[building.owners.indexOf(owner)] = { ...owner, quantity: owner.quantity + holding.quantity };
    }
  }
  return [...byCode.values()]
    .map((building): FoldedHolding => ({
      code: building.code,
      name: building.name,
      quantity: building.quantity,
      cost: building.cost,
      averagePrice: Math.round(building.cost / building.quantity),
      reportedPrice: building.reportedPrice,
      owners: building.owners,
    }))
    .sort((a, b) => b.reportedPrice * b.quantity - a.reportedPrice * a.quantity || a.code.localeCompare(b.code));
}

export function priceHolding(holding: FoldedHolding, livePrice: number | null): PricedHolding {
  const currentPrice = livePrice !== null && livePrice > 0 ? livePrice : holding.reportedPrice;
  const evaluation = currentPrice * holding.quantity;
  const profit = evaluation - holding.cost;
  return { currentPrice, evaluation, profit, profitRateCenti: holding.cost > 0 ? Math.round((profit * 10_000) / holding.cost) : null };
}

export interface PortfolioTotals {
  readonly evaluation: number;
  readonly profit: number;
  readonly deposit: number;
  readonly counted: number;
}

export function totalsOf(accounts: readonly AccountView[]): PortfolioTotals {
  let evaluation = 0;
  let profit = 0;
  let deposit = 0;
  let counted = 0;
  for (const view of accounts) {
    if (view.balance === null) continue;
    counted += 1;
    evaluation += view.balance.totalEvaluation;
    profit += view.balance.totalProfit;
    deposit += view.deposit ?? 0;
  }
  return { evaluation, profit, deposit, counted };
}
