import { buffer, concat, u16be, utf8 } from "./bytes";

const KEM_ID = 0x0010;
const KDF_ID = 0x0001;
const AEAD_ID = 0x0002;
const NH = 32;
const NK = 32;
const NN = 12;
const HPKE_V1 = utf8("HPKE-v1");
const KEM_SUITE = concat(utf8("KEM"), u16be(KEM_ID));
const HPKE_SUITE = concat(utf8("HPKE"), u16be(KEM_ID), u16be(KDF_ID), u16be(AEAD_ID));
const MODE_BASE = 0x00;

export interface Sealed {
  readonly enc: Uint8Array;
  readonly ciphertext: Uint8Array;
}

async function hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const imported = await crypto.subtle.importKey("raw", buffer(key.length > 0 ? key : new Uint8Array(NH)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", imported, buffer(data)));
}

const extract = (salt: Uint8Array, ikm: Uint8Array) => hmac(salt, ikm);

async function expand(prk: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  let previous: Uint8Array = new Uint8Array(0);
  const out: Uint8Array[] = [];
  let produced = 0;
  for (let counter = 1; produced < length; counter++) {
    previous = await hmac(prk, concat(previous, info, Uint8Array.of(counter)));
    out.push(previous);
    produced += previous.length;
  }
  return concat(...out).slice(0, length);
}

const labeledExtract = (suite: Uint8Array, salt: Uint8Array, label: string, ikm: Uint8Array) => extract(salt, concat(HPKE_V1, suite, utf8(label), ikm));

const labeledExpand = (suite: Uint8Array, prk: Uint8Array, label: string, info: Uint8Array, length: number) => expand(prk, concat(u16be(length), HPKE_V1, suite, utf8(label), info), length);

async function sharedSecret(dh: Uint8Array, enc: Uint8Array, recipient: Uint8Array): Promise<Uint8Array> {
  const prk = await labeledExtract(KEM_SUITE, new Uint8Array(0), "eae_prk", dh);
  return labeledExpand(KEM_SUITE, prk, "shared_secret", concat(enc, recipient), NH);
}

async function keySchedule(shared: Uint8Array, info: Uint8Array): Promise<{ key: CryptoKey; nonce: Uint8Array }> {
  const pskIdHash = await labeledExtract(HPKE_SUITE, new Uint8Array(0), "psk_id_hash", new Uint8Array(0));
  const infoHash = await labeledExtract(HPKE_SUITE, new Uint8Array(0), "info_hash", info);
  const context = concat(Uint8Array.of(MODE_BASE), pskIdHash, infoHash);
  const secret = await labeledExtract(HPKE_SUITE, shared, "secret", new Uint8Array(0));
  const rawKey = await labeledExpand(HPKE_SUITE, secret, "key", context, NK);
  const nonce = await labeledExpand(HPKE_SUITE, secret, "base_nonce", context, NN);
  const key = await crypto.subtle.importKey("raw", buffer(rawKey), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
  rawKey.fill(0);
  return { key, nonce };
}

async function importRecipient(raw: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", buffer(raw), { name: "ECDH", namedCurve: "P-256" }, false, []);
}

export async function seal(recipient: Uint8Array, info: Uint8Array, aad: Uint8Array, plaintext: Uint8Array): Promise<Sealed> {
  const ephemeral = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const enc = new Uint8Array(await crypto.subtle.exportKey("raw", ephemeral.publicKey));
  const dh = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: await importRecipient(recipient) }, ephemeral.privateKey, 256));
  const shared = await sharedSecret(dh, enc, recipient);
  dh.fill(0);
  const { key, nonce } = await keySchedule(shared, info);
  shared.fill(0);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: buffer(nonce), additionalData: buffer(aad) }, key, buffer(plaintext)));
  return { enc, ciphertext };
}

export async function open(privateKey: CryptoKey, recipient: Uint8Array, info: Uint8Array, aad: Uint8Array, sealed: Sealed): Promise<Uint8Array> {
  const ephemeral = await importRecipient(sealed.enc);
  const dh = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: ephemeral }, privateKey, 256));
  const shared = await sharedSecret(dh, sealed.enc, recipient);
  dh.fill(0);
  const { key, nonce } = await keySchedule(shared, info);
  shared.fill(0);
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: buffer(nonce), additionalData: buffer(aad) }, key, buffer(sealed.ciphertext)));
}
