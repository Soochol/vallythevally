import type { OrderCommand } from "../api/generated/contract/OrderCommand";
import type { OrderPrice } from "../api/generated/contract/OrderPrice";
import type { SignedOrder } from "../api/generated/contract/SignedOrder";
import type { SignedOrderSwitch } from "../api/generated/contract/SignedOrderSwitch";
import { base64url, type DeviceSigner } from "../feed/ticket";

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{16,64}$/;

export const validIdempotencyKey = (key: string): boolean => IDEMPOTENCY_KEY.test(key);

const priceText = (price: OrderPrice): string => (price.kind === "limit" ? `limit:${price.price}` : "market");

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
