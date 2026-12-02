use std::collections::HashMap;
use std::net::SocketAddr;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use contract::envelope::{GatewayKeyCertificate, RootPublicKey};
use contract::secret::SecretText;
use contract::ticket::{CellId, TicketPublicKey};
use ring::rand::{SecureRandom, SystemRandom};
use ring::signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair, KeyPair};
use zeroize::Zeroizing;

use crate::cell::{CellConfig, DEFAULT_CAPACITY};
use crate::envelope::GatewayKey;

pub const DEFAULT_BIND: &str = "127.0.0.1:8791";
pub const INTERNAL_TOKEN_MIN_CHARS: usize = 32;
pub const MIN_CERTIFICATE_LEFT_SECS: i64 = 7 * 86_400;
pub const ENV_PREFIX: &str = "TIKK_GW_";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SettingsError(pub String);

impl std::fmt::Display for SettingsError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for SettingsError {}

pub type Seed = Zeroizing<[u8; 32]>;

pub struct KeySetting {
    pub seed: Seed,
    pub certificate: GatewayKeyCertificate,
}

impl KeySetting {
    pub fn key(&self) -> GatewayKey {
        GatewayKey::derive(self.certificate.recipient, &self.seed)
    }
}

pub struct GatewaySettings {
    pub bind: SocketAddr,
    pub cell: CellConfig,
    pub app_origin: String,
    pub vault_origin: String,
    pub ticket_key: TicketPublicKey,
    pub key: KeySetting,
    pub lease_key: Option<KeySetting>,
    pub proof_seed: Seed,
    pub api_url: String,
    pub internal_token: SecretText,
}

fn fail<T>(message: impl Into<String>) -> Result<T, SettingsError> {
    Err(SettingsError(message.into()))
}

pub fn parse_seed(name: &str, text: &str) -> Result<Seed, SettingsError> {
    let bytes = Zeroizing::new(URL_SAFE_NO_PAD.decode(text.trim()).map_err(|_| SettingsError(format!("{name}는 base64url이어야 합니다")))?);
    let mut seed = Zeroizing::new([0u8; 32]);
    if bytes.len() != seed.len() {
        return fail(format!("{name}는 32바이트여야 합니다"));
    }
    seed.copy_from_slice(&bytes);
    Ok(seed)
}

pub fn parse_origin(name: &str, text: &str) -> Result<String, SettingsError> {
    let local = ["http://localhost", "http://127.0.0.1"].iter().any(|prefix| text == *prefix || text.strip_prefix(prefix).is_some_and(|rest| rest.starts_with(':')));
    let rest = text.strip_prefix("https://").or_else(|| local.then(|| text.split_once("://").map_or("", |(_, rest)| rest)));
    match rest {
        Some(host) if !host.is_empty() && !host.contains(['/', '?', '#', '@']) && !host.chars().any(char::is_whitespace) => Ok(text.to_owned()),
        _ => fail(format!("{name}는 경로 없는 https 출처여야 합니다(개발용 localhost만 http)")),
    }
}

fn key_setting(seed_name: &str, certificate_name: &str, seed: &str, certificate: &str, root: &RootPublicKey, now_secs: i64) -> Result<KeySetting, SettingsError> {
    let seed = parse_seed(seed_name, seed)?;
    let certificate: GatewayKeyCertificate = serde_json::from_str(certificate).map_err(|_| SettingsError(format!("{certificate_name}는 게이트웨이 키 인증서 JSON이어야 합니다")))?;
    let setting = KeySetting { seed, certificate };
    if setting.key().public_key() != setting.certificate.public_key {
        return fail(format!("{certificate_name}의 공개키가 {seed_name}에서 나온 키와 다릅니다"));
    }
    if !setting.certificate.verify(root, now_secs) {
        return fail(format!("{certificate_name}가 루트 키 서명과 맞지 않거나 만료됐습니다"));
    }
    if setting.certificate.not_after - now_secs < MIN_CERTIFICATE_LEFT_SECS {
        return fail(format!("{certificate_name}의 남은 기간이 7일보다 짧습니다. 새로 발급합니다"));
    }
    Ok(setting)
}

impl GatewaySettings {
    pub fn from_values(values: &HashMap<String, String>, now_secs: i64) -> Result<GatewaySettings, SettingsError> {
        let get = |name: &str| values.get(name).map(|value| value.trim()).filter(|value| !value.is_empty());
        let required = |name: &str| get(name).ok_or_else(|| SettingsError(format!("{name}가 필요합니다")));
        let bind = get("TIKK_GW_BIND").unwrap_or(DEFAULT_BIND).parse::<SocketAddr>().map_err(|_| SettingsError("TIKK_GW_BIND를 읽을 수 없습니다".into()))?;
        let cell = required("TIKK_GW_CELL")?.parse::<u16>().map_err(|_| SettingsError("TIKK_GW_CELL은 0~65535 정수여야 합니다".into()))?;
        let capacity = match get("TIKK_GW_CELL_CAPACITY") {
            None => DEFAULT_CAPACITY,
            Some(text) => text.parse::<usize>().ok().filter(|capacity| *capacity > 0).ok_or_else(|| SettingsError("TIKK_GW_CELL_CAPACITY는 1 이상 정수여야 합니다".into()))?,
        };
        let ticket_key = TicketPublicKey::from_base64url(required("TIKK_GW_TICKET_PUBLIC_KEY")?).map_err(|_| SettingsError("TIKK_GW_TICKET_PUBLIC_KEY는 32바이트 base64url이어야 합니다".into()))?;
        let root = RootPublicKey::from_base64url(required("TIKK_GW_ROOT_PUBLIC_KEY")?).map_err(|_| SettingsError("TIKK_GW_ROOT_PUBLIC_KEY는 65바이트 base64url이어야 합니다".into()))?;
        let key = key_setting("TIKK_GW_KEY_SEED", "TIKK_GW_KEY_CERTIFICATE", required("TIKK_GW_KEY_SEED")?, required("TIKK_GW_KEY_CERTIFICATE")?, &root, now_secs)?;
        let lease_key = match (get("TIKK_GW_LEASE_KEY_SEED"), get("TIKK_GW_LEASE_KEY_CERTIFICATE")) {
            (None, None) => None,
            (Some(seed), Some(certificate)) => Some(key_setting("TIKK_GW_LEASE_KEY_SEED", "TIKK_GW_LEASE_KEY_CERTIFICATE", seed, certificate, &root, now_secs)?),
            _ => return fail("TIKK_GW_LEASE_KEY_SEED와 TIKK_GW_LEASE_KEY_CERTIFICATE는 함께 줍니다"),
        };
        if lease_key.as_ref().is_some_and(|lease| lease.certificate.recipient == key.certificate.recipient) {
            return fail("임대 키는 연결 키와 다른 recipient로 발급합니다");
        }
        let internal_token = required("TIKK_GW_INTERNAL_TOKEN")?;
        if internal_token.len() < INTERNAL_TOKEN_MIN_CHARS || !internal_token.bytes().all(|byte| byte.is_ascii_graphic()) {
            return fail(format!("TIKK_GW_INTERNAL_TOKEN은 공백 없는 {INTERNAL_TOKEN_MIN_CHARS}자 이상이어야 합니다"));
        }
        let api_url = required("TIKK_GW_API_URL")?;
        if !(api_url.starts_with("http://") || api_url.starts_with("https://")) {
            return fail("TIKK_GW_API_URL은 http(s) 주소여야 합니다");
        }
        Ok(GatewaySettings {
            bind,
            cell: CellConfig { capacity, ..CellConfig::new(CellId(cell)) },
            app_origin: parse_origin("TIKK_GW_APP_ORIGIN", required("TIKK_GW_APP_ORIGIN")?)?,
            vault_origin: parse_origin("TIKK_GW_VAULT_ORIGIN", required("TIKK_GW_VAULT_ORIGIN")?)?,
            ticket_key,
            key,
            lease_key,
            proof_seed: parse_seed("TIKK_GW_PROOF_SEED", required("TIKK_GW_PROOF_SEED")?)?,
            api_url: api_url.trim_end_matches('/').to_owned(),
            internal_token: SecretText::new(internal_token.to_owned()),
        })
    }
}

pub fn parse_env_file(text: &str) -> HashMap<String, String> {
    text.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .filter_map(|line| line.split_once('='))
        .map(|(name, value)| (name.trim().to_owned(), value.trim().to_owned()))
        .collect()
}

pub fn new_seed() -> Result<Seed, SettingsError> {
    let mut seed = Zeroizing::new([0u8; 32]);
    SystemRandom::new().fill(seed.as_mut()).map_err(|_| SettingsError("난수를 만들지 못했습니다".into()))?;
    Ok(seed)
}

pub fn encode_seed(seed: &Seed) -> Zeroizing<String> {
    Zeroizing::new(URL_SAFE_NO_PAD.encode(seed.as_ref()))
}

pub fn new_root_pkcs8() -> Result<Zeroizing<Vec<u8>>, SettingsError> {
    let document = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &SystemRandom::new()).map_err(|_| SettingsError("루트 키를 만들지 못했습니다".into()))?;
    Ok(Zeroizing::new(document.as_ref().to_vec()))
}

fn root_pair(pkcs8: &[u8]) -> Result<EcdsaKeyPair, SettingsError> {
    EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, pkcs8, &SystemRandom::new()).map_err(|_| SettingsError("루트 키 파일이 P-256 PKCS#8이 아닙니다".into()))
}

pub fn root_public_key(pkcs8: &[u8]) -> Result<RootPublicKey, SettingsError> {
    let pair = root_pair(pkcs8)?;
    let bytes: [u8; 65] = pair.public_key().as_ref().try_into().map_err(|_| SettingsError("루트 공개키 길이가 맞지 않습니다".into()))?;
    Ok(RootPublicKey::from_bytes(bytes))
}

pub fn certify(pkcs8: &[u8], recipient: contract::envelope::RecipientKeyId, seed: &Seed, not_after: i64) -> Result<GatewayKeyCertificate, SettingsError> {
    let pair = root_pair(pkcs8)?;
    let public_key = GatewayKey::derive(recipient, seed).public_key();
    let signature = pair.sign(&SystemRandom::new(), &GatewayKeyCertificate::signing_input(recipient, &public_key, not_after)).map_err(|_| SettingsError("인증서에 서명하지 못했습니다".into()))?;
    let signature: [u8; 64] = signature.as_ref().try_into().map_err(|_| SettingsError("서명 길이가 맞지 않습니다".into()))?;
    Ok(GatewayKeyCertificate { recipient, public_key, not_after, signature: contract::envelope::RootSignature::from_bytes(signature) })
}
