import type { GatewayKeyCertificate } from "../api/generated/contract/GatewayKeyCertificate";
import { buffer, concat, fromBase64url, i64le, u32le, utf8 } from "./bytes";

export type { GatewayKeyCertificate };

const GATEWAY_KEY_CONTEXT = utf8("tikk-gateway-key-v1\0");

export interface TrustedGatewayKey {
  readonly recipient: number;
  readonly publicKey: Uint8Array;
}

export function certificateSigningInput(recipient: number, publicKey: Uint8Array, notAfter: number): Uint8Array {
  return concat(GATEWAY_KEY_CONTEXT, u32le(recipient), publicKey, i64le(notAfter));
}

export async function verifyGatewayKey(certificate: GatewayKeyCertificate, rootPublicKey: Uint8Array, nowSecs: number): Promise<TrustedGatewayKey | null> {
  if (!Number.isSafeInteger(certificate.notAfter) || !Number.isSafeInteger(certificate.recipient) || certificate.recipient < 0 || certificate.recipient > 0xffff_ffff || !(nowSecs < certificate.notAfter)) return null;
  let publicKey: Uint8Array;
  let signature: Uint8Array;
  try {
    publicKey = fromBase64url(certificate.publicKey);
    signature = fromBase64url(certificate.signature);
  } catch {
    return null;
  }
  if (publicKey.length !== 65 || publicKey[0] !== 4 || signature.length !== 64) return null;
  const root = await crypto.subtle.importKey("raw", buffer(rootPublicKey), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, root, buffer(signature), buffer(certificateSigningInput(certificate.recipient, publicKey, certificate.notAfter)));
  return ok ? { recipient: certificate.recipient, publicKey } : null;
}
