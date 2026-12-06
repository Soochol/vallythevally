import type { AccumulateRule } from "../api/generated/contract/AccumulateRule";
import type { OrderCommand } from "../api/generated/contract/OrderCommand";
import type { OrderPrice } from "../api/generated/contract/OrderPrice";
import type { SignedOrder } from "../api/generated/contract/SignedOrder";
import type { SignedAccumulateRule } from "../api/generated/contract/SignedAccumulateRule";
import type { SignedOrderResolution } from "../api/generated/contract/SignedOrderResolution";
import type { SignedOrderSwitch } from "../api/generated/contract/SignedOrderSwitch";
import { base64url, type DeviceSigner } from "../feed/ticket";

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{16,64}$/;

export const validIdempotencyKey = (key: string): boolean => IDEMPOTENCY_KEY.test(key);

const priceText = (price: OrderPrice): string => (price.kind === "limit" ? `limit:${price.price}` : price.kind);

export function orderSigningInput(command: OrderCommand, idempotencyKey: string, signedAtMs: number): string {
  const head = `tikk-order-v1\n${idempotencyKey}\n${signedAtMs}\n${command.target.broker}\n${command.target.brokerAccount}\n`;
  switch (command.type) {
    case "place":
      return `${head}place\n${command.symbol}\n${command.side}\n${command.venue}\n${priceText(command.price)}\n${command.quantity}`;
    case "amend":
      return `${head}amend\n${command.symbol}\n${command.originalOrderNo}\n${priceText(command.price)}\n${command.quantity}`;
    case "cancel":
      return `${head}cancel\n${command.symbol}\n${command.originalOrderNo}\n${command.quantity ?? "all"}`;
  }
}

export const switchSigningInput = (enabled: boolean, signedAtMs: number): string => `tikk-order-switch-v1\n${enabled ? "on" : "off"}\n${signedAtMs}`;

export async function signOrder(signer: DeviceSigner, command: OrderCommand, idempotencyKey: string, signedAtMs: number): Promise<SignedOrder> {
  if (!validIdempotencyKey(idempotencyKey)) throw new Error("멱등 키는 영숫자·-·_ 16~64자다");
  const signature = await signer.sign(orderSigningInput(command, idempotencyKey, signedAtMs));
  return { deviceKey: base64url(await signer.publicKey()), command, idempotencyKey, signedAtMs, signature: base64url(signature) };
}

export async function signSwitch(signer: DeviceSigner, enabled: boolean, signedAtMs: number): Promise<SignedOrderSwitch> {
  const signature = await signer.sign(switchSigningInput(enabled, signedAtMs));
  return { deviceKey: base64url(await signer.publicKey()), enabled, signedAtMs, signature: base64url(signature) };
}

export const resolutionSigningInput = (idempotencyKey: string, orderNo: string | null, signedAtMs: number): string => `tikk-order-resolve-v1\n${idempotencyKey}\n${orderNo ?? "none"}\n${signedAtMs}`;

export async function signResolution(signer: DeviceSigner, idempotencyKey: string, orderNo: string | null, signedAtMs: number): Promise<SignedOrderResolution> {
  const signature = await signer.sign(resolutionSigningInput(idempotencyKey, orderNo, signedAtMs));
  const base = { deviceKey: base64url(await signer.publicKey()), idempotencyKey, signedAtMs, signature: base64url(signature) };
  return orderNo === null ? base : { ...base, orderNo };
}

const basisText = (basis: AccumulateRule["basis"]): string => (basis.kind === "amount" ? `amount\n${basis.won}` : `quantity\n${basis.shares}`);

function cycleText(cycle: AccumulateRule["cycle"]): string {
  switch (cycle.kind) {
    case "daily":
      return "daily";
    case "weekly":
      return `weekly\n${cycle.weekdays}`;
    case "monthly":
      return `monthly\n${cycle.day ?? "last"}`;
  }
}

export function accumulateRuleSigningInput(rule: AccumulateRule, signedAtMs: number): string {
  const cap = rule.priceCapWon === null ? "none" : String(rule.priceCapWon);
  return `tikk-accumulate-rule-v1\n${rule.id}\n${rule.target.broker}\n${rule.target.brokerAccount}\n${rule.symbol}\n${basisText(rule.basis)}\n${cycleText(rule.cycle)}\n${rule.atMinute}\n${rule.orderKind}\n${cap}\n${rule.expiresAtMs}\n${signedAtMs}`;
}

export async function deviceKeyFingerprint(publicKey: Uint8Array<ArrayBuffer>): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", publicKey)));
}

export async function signAccumulateRule(signer: DeviceSigner, rule: AccumulateRule, signedAtMs: number): Promise<SignedAccumulateRule> {
  const signature = await signer.sign(accumulateRuleSigningInput(rule, signedAtMs));
  return { rule, deviceKey: await deviceKeyFingerprint(new Uint8Array(await signer.publicKey())), signedAtMs, signature: base64url(signature) };
}
