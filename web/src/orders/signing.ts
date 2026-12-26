import type { OrderCommand } from "../api/generated/contract/OrderCommand";
import type { OrderFunding } from "../api/generated/contract/OrderFunding";
import type { OrderPrice } from "../api/generated/contract/OrderPrice";
import type { SignedOrder } from "../api/generated/contract/SignedOrder";
import type { SignedOrderResolution } from "../api/generated/contract/SignedOrderResolution";
import { base64url, type DeviceSigner } from "../feed/ticket";

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{16,64}$/;

export const validIdempotencyKey = (key: string): boolean => IDEMPOTENCY_KEY.test(key);

const FUNDING_SUFFIX: Readonly<Record<OrderFunding, string>> = { cash: "", cash_margin: "\ncash_margin", credit: "\ncredit" };

const priceText = (price: OrderPrice): string => {
  switch (price.kind) {
    case "limit":
      return `limit:${price.price}`;
    case "after_hours_close":
      return `after_hours_close:${price.session}`;
    case "stop_limit":
      return `stop_limit:${price.trigger}:${price.limit}`;
    case "market":
    case "best_limit":
      return price.kind;
  }
};

export function orderSigningInput(command: OrderCommand, idempotencyKey: string, signedAtMs: number): string {
  const head = `tikk-order-v1\n${idempotencyKey}\n${signedAtMs}\n${command.target.broker}\n${command.target.brokerAccount}\n`;
  switch (command.type) {
    case "place":
      return `${head}place\n${command.symbol}\n${command.side}\n${command.venue}\n${priceText(command.price)}\n${command.quantity}${FUNDING_SUFFIX[command.funding ?? "cash"]}`;
    case "amend":
      return `${head}amend\n${command.symbol}\n${command.originalOrderNo}\n${priceText(command.price)}\n${command.quantity}`;
    case "cancel":
      return `${head}cancel\n${command.symbol}\n${command.originalOrderNo}\n${command.quantity ?? "all"}`;
  }
}

export async function signOrder(signer: DeviceSigner, command: OrderCommand, idempotencyKey: string, signedAtMs: number): Promise<SignedOrder> {
  if (!validIdempotencyKey(idempotencyKey)) throw new Error("멱등 키는 영숫자·-·_ 16~64자다");
  const signature = await signer.sign(orderSigningInput(command, idempotencyKey, signedAtMs));
  return { deviceKey: base64url(await signer.publicKey()), command, idempotencyKey, signedAtMs, signature: base64url(signature) };
}

export const resolutionSigningInput = (idempotencyKey: string, orderNo: string | null, signedAtMs: number): string => `tikk-order-resolve-v1\n${idempotencyKey}\n${orderNo ?? "none"}\n${signedAtMs}`;

export async function signResolution(signer: DeviceSigner, idempotencyKey: string, orderNo: string | null, signedAtMs: number): Promise<SignedOrderResolution> {
  const signature = await signer.sign(resolutionSigningInput(idempotencyKey, orderNo, signedAtMs));
  const base = { deviceKey: base64url(await signer.publicKey()), idempotencyKey, signedAtMs, signature: base64url(signature) };
  return orderNo === null ? base : { ...base, orderNo };
}

export async function deviceKeyFingerprint(publicKey: Uint8Array<ArrayBuffer>): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", publicKey)));
}
