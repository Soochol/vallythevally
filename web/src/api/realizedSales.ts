export interface RealizedDaySale {
  readonly day: string;
  readonly code: string;
  readonly name: string;
  readonly qty: number;
  readonly buyAmt: number;
  readonly sellAmt: number;
  readonly fee: number;
  readonly tax: number;
}
