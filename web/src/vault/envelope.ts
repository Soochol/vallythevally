import { concat, fromBase64url, i64le, toBase64url, u32le, utf8 } from "./bytes";

export const ENVELOPE_VERSION = 1;
export const HPKE_ENC_BYTES = 65;
export const ENVELOPE_MAX_LIFETIME_SECS = 120;
export const VAULT_RECIPIENT = 0;
const AAD_CONTEXT = utf8("tikk-envelope-aad-v1\0");
const SUITE = [0x0010, 0x0001, 0x0002] as const;

export type SealPurpose = "keys_to_gateway" | "tokens_to_vault" | "lease_to_gateway";

const PURPOSE_WIRE: Record<SealPurpose, number> = { keys_to_gateway: 1, tokens_to_vault: 2, lease_to_gateway: 3 };

export const LEASE_MAX_LIFETIME_SECS = 90 * 24 * 60 * 60;

export const HPKE_INFO: Record<SealPurpose, Uint8Array> = {
  keys_to_gateway: utf8("tikk-envelope-v1 keys-to-gateway"),
  tokens_to_vault: utf8("tikk-envelope-v1 tokens-to-vault"),
  lease_to_gateway: utf8("tikk-envelope-v1 lease-to-gateway"),
};

export interface SealedEnvelope {
  readonly purpose: SealPurpose;
  readonly recipient: number;
  readonly expiresAt: number;
  readonly nonce: Uint8Array;
  readonly enc: Uint8Array;
  readonly ciphertext: Uint8Array;
}

export interface TicketParty {
  readonly account: Uint8Array;
  readonly deviceKey: Uint8Array;
  readonly cell: number | null;
  readonly expiresAt: number;
}

const TICKET_CLAIMS_BYTES = 85;

export function ticketParty(ticket: string): TicketParty {
  const [claimsText] = ticket.split(".");
  const claims = fromBase64url(claimsText ?? "");
  if (claims.length !== TICKET_CLAIMS_BYTES || claims[0] !== 1) throw new Error("입장권 형식이 틀렸다");
  const view = new DataView(claims.buffer, claims.byteOffset, claims.byteLength);
  return {
    cell: claims[2] === 1 ? view.getUint16(3, true) : null,
    account: claims.slice(5, 21),
    deviceKey: claims.slice(21, 53),
    expiresAt: Number(view.getBigInt64(77, true)),
  };
}

function header(envelope: Omit<SealedEnvelope, "enc" | "ciphertext">): Uint8Array {
  const suite = new Uint8Array(6);
  const view = new DataView(suite.buffer);
  SUITE.forEach((id, i) => view.setUint16(i * 2, id, true));
  return concat(Uint8Array.of(ENVELOPE_VERSION, PURPOSE_WIRE[envelope.purpose]), suite, u32le(envelope.recipient), i64le(envelope.expiresAt), envelope.nonce);
}

export function envelopeAad(envelope: Omit<SealedEnvelope, "enc" | "ciphertext">, party: Pick<TicketParty, "account" | "deviceKey">): Uint8Array {
  return concat(AAD_CONTEXT, Uint8Array.of(PURPOSE_WIRE[envelope.purpose]), u32le(envelope.recipient), party.account, party.deviceKey, i64le(envelope.expiresAt), envelope.nonce);
}

export function encodeEnvelope(envelope: SealedEnvelope): Uint8Array {
  if (envelope.enc.length !== HPKE_ENC_BYTES || envelope.nonce.length !== 16) throw new Error("봉투 칸 길이가 틀렸다");
  return concat(header(envelope), envelope.enc, u32le(envelope.ciphertext.length), envelope.ciphertext);
}

const HEADER_BYTES = 105;

export function decodeEnvelope(bytes: Uint8Array): SealedEnvelope {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < HEADER_BYTES || bytes[0] !== ENVELOPE_VERSION) throw new Error("봉투 형식이 틀렸다");
  const purpose = (Object.keys(PURPOSE_WIRE) as SealPurpose[]).find((key) => PURPOSE_WIRE[key] === bytes[1]);
  if (!purpose) throw new Error("봉투 용도를 모른다");
  if (SUITE.some((id, i) => view.getUint16(2 + i * 2, true) !== id)) throw new Error("봉투 HPKE 묶음이 다르다");
  const length = view.getUint32(101, true);
  if (bytes.length !== HEADER_BYTES + length) throw new Error("봉투 길이가 틀렸다");
  return { purpose, recipient: view.getUint32(8, true), expiresAt: Number(view.getBigInt64(12, true)), nonce: bytes.slice(20, 36), enc: bytes.slice(36, 101), ciphertext: bytes.slice(HEADER_BYTES) };
}

export const envelopeToBase64url = (envelope: SealedEnvelope) => toBase64url(encodeEnvelope(envelope));
export const envelopeFromBase64url = (text: string) => decodeEnvelope(fromBase64url(text));
