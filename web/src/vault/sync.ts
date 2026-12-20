import type { VaultBlob } from "../api/generated/contract/VaultBlob";
import type { VaultKdf } from "../api/generated/contract/VaultKdf";
import { isBroker } from "./brokerKeys";
import { buffer, fromBase64url, toBase64url, utf8 } from "./bytes";
import type { StoredKey } from "./store";

export const VAULT_BLOB_FORMAT = 1;
export const PASSWORD_MIN_CHARS = 10;
export const PBKDF2_MIN_ITERATIONS = 600_000;
export const ARGON2ID_MIN_MEMORY_KIB = 64 * 1024;
export const ARGON2ID_MIN_ITERATIONS = 3;
export const DEFAULT_KDF: VaultKdf = { kind: "pbkdf2_sha256", iterations: PBKDF2_MIN_ITERATIONS };
const SALT_BYTES = 16;
const IV_BYTES = 12;

const COMMON_PASSWORDS = new Set([
  "1234567890", "12345678910", "0123456789", "1q2w3e4r5t", "1q2w3e4r5t6y", "qwertyuiop", "qwerty12345", "asdfghjkl;", "password12", "password123",
  "password1!", "iloveyou12", "abcdefghij", "abcd123456", "a123456789", "aa12345678", "qwer123456", "zxcvbnm123", "1111111111", "0000000000",
  "q1w2e3r4t5", "passw0rd12", "admin12345", "letmein123", "welcome123", "sarang1234", "saranghae1", "dlrudals12", "gkstjdwls1", "tlsehd1234",
]);

const WORDS = [
  "하늘", "바다", "구름", "바람", "나무", "숲길", "강물", "들판", "새벽", "노을", "별빛", "달빛", "햇살", "소나기", "눈송이", "안개",
  "사과", "포도", "수박", "감귤", "자두", "앵두", "호두", "밤톨", "보리", "옥수수", "감자", "당근", "고추", "마늘", "생강", "대추",
  "고래", "참새", "까치", "제비", "여우", "다람쥐", "거북", "토끼", "사슴", "부엉이", "펭귄", "수달", "고양이", "강아지", "코끼리", "기린",
  "연필", "공책", "가방", "우산", "시계", "안경", "모자", "장갑", "양말", "열쇠", "등불", "촛불", "거울", "액자", "화분", "의자",
  "기차", "버스", "자전거", "배낭", "지도", "나침반", "등대", "다리", "골목", "광장", "시장", "정원", "공원", "언덕", "계곡", "호수",
  "봄날", "여름", "가을", "겨울", "아침", "점심", "저녁", "한밤", "주말", "휴일", "생일", "축제", "소풍", "산책", "여행", "편지",
  "노래", "피아노", "기타", "북소리", "춤사위", "그림", "사진", "영화", "연극", "동화", "시집", "일기", "수첩", "달력", "엽서", "선물",
  "파랑", "초록", "노랑", "보라", "분홍", "주황", "하양", "검정", "은빛", "금빛", "구리", "진주", "호박", "비취", "수정", "산호",
];

export type SyncFailure = "wrong_password" | "weak_kdf" | "bad_blob" | "open_failed";

export function passwordProblem(password: string, account: string): string | null {
  if ([...password].length < PASSWORD_MIN_CHARS) return `비밀번호는 ${PASSWORD_MIN_CHARS}자 이상이어야 합니다.`;
  if (COMMON_PASSWORDS.has(password.toLowerCase())) return "흔한 비밀번호라 쓸 수 없습니다.";
  if (password === account) return "계정 이름은 비밀번호로 쓸 수 없습니다.";
  return null;
}

export function suggestPassphrase(random: (count: number) => Uint8Array = (count) => crypto.getRandomValues(new Uint8Array(count))): string {
  const bytes = random(5);
  return [...bytes].map((byte) => WORDS[byte % WORDS.length]).join("-");
}

export function kdfText(kdf: VaultKdf): string {
  return kdf.kind === "argon2id" ? `argon2id:m=${kdf.memoryKib},t=${kdf.iterations},p=${kdf.parallelism}` : `pbkdf2-sha256:i=${kdf.iterations}`;
}

export function kdfMeetsFloor(kdf: VaultKdf): boolean {
  return kdf.kind === "argon2id" ? kdf.memoryKib >= ARGON2ID_MIN_MEMORY_KIB && kdf.iterations >= ARGON2ID_MIN_ITERATIONS && kdf.parallelism >= 1 : kdf.iterations >= PBKDF2_MIN_ITERATIONS;
}

function aad(account: string, format: number, kdf: VaultKdf, version: number): Uint8Array {
  return utf8(`tikk-vault-sync-v1\n${account}\n${format}\n${kdfText(kdf)}\n${version}`);
}

async function derive(password: string, salt: Uint8Array, kdf: VaultKdf): Promise<CryptoKey | null> {
  if (kdf.kind !== "pbkdf2_sha256") return null;
  const secret = utf8(password);
  try {
    const base = await crypto.subtle.importKey("raw", buffer(secret), "PBKDF2", false, ["deriveKey"]);
    return await crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: buffer(salt), iterations: kdf.iterations }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  } finally {
    secret.fill(0);
  }
}

function plainKeys(keys: readonly StoredKey[]): StoredKey[] {
  return keys.map(({ broker, label, appKey, appSecret, htsId, accountNo }) => ({ broker, label, appKey, appSecret, ...(htsId ? { htsId } : {}), ...(accountNo ? { accountNo } : {}) }));
}

export async function sealKeys(keys: readonly StoredKey[], password: string, account: string, version: number, kdf: VaultKdf = DEFAULT_KDF, random: (count: number) => Uint8Array = (count) => crypto.getRandomValues(new Uint8Array(count))): Promise<VaultBlob> {
  const salt = random(SALT_BYTES);
  const iv = random(IV_BYTES);
  const key = await derive(password, salt, kdf);
  if (key === null) throw new Error("이 브라우저에서 쓸 수 없는 키 유도 방식입니다");
  const plain = utf8(JSON.stringify({ keys: plainKeys(keys) }));
  try {
    const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv: buffer(iv), additionalData: buffer(aad(account, VAULT_BLOB_FORMAT, kdf, version)) }, key, buffer(plain));
    return { format: VAULT_BLOB_FORMAT, version, kdf, salt: toBase64url(salt), iv: toBase64url(iv), ciphertext: toBase64url(new Uint8Array(sealed)) };
  } finally {
    plain.fill(0);
  }
}

function isStoredKey(value: unknown): value is StoredKey {
  if (typeof value !== "object" || value === null) return false;
  const key = value as Record<string, unknown>;
  const optional = (field: unknown) => field === undefined || typeof field === "string";
  return isBroker(key.broker) && typeof key.label === "string" && typeof key.appKey === "string" && typeof key.appSecret === "string" && optional(key.htsId) && optional(key.accountNo);
}

export async function openKeys(blob: VaultBlob, password: string, account: string): Promise<{ readonly ok: true; readonly keys: StoredKey[] } | { readonly ok: false; readonly code: SyncFailure }> {
  if (blob.format !== VAULT_BLOB_FORMAT) return { ok: false, code: "bad_blob" };
  if (!kdfMeetsFloor(blob.kdf)) return { ok: false, code: "weak_kdf" };
  let salt: Uint8Array;
  let iv: Uint8Array;
  let data: Uint8Array;
  try {
    [salt, iv, data] = [fromBase64url(blob.salt), fromBase64url(blob.iv), fromBase64url(blob.ciphertext)];
  } catch {
    return { ok: false, code: "bad_blob" };
  }
  if (salt.length !== SALT_BYTES || iv.length !== IV_BYTES) return { ok: false, code: "bad_blob" };
  let key: CryptoKey | null;
  try {
    key = await derive(password, salt, blob.kdf);
  } catch {
    return { ok: false, code: "open_failed" };
  }
  if (key === null) return { ok: false, code: "weak_kdf" };
  let plain: Uint8Array;
  try {
    plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: buffer(iv), additionalData: buffer(aad(account, blob.format, blob.kdf, blob.version)) }, key, buffer(data)));
  } catch {
    return { ok: false, code: "wrong_password" };
  }
  try {
    const parsed = JSON.parse(new TextDecoder().decode(plain)) as { keys?: unknown };
    return Array.isArray(parsed.keys) && parsed.keys.every(isStoredKey) ? { ok: true, keys: parsed.keys } : { ok: false, code: "bad_blob" };
  } catch {
    return { ok: false, code: "bad_blob" };
  } finally {
    plain.fill(0);
  }
}
