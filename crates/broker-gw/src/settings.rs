use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use contract::Broker;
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum GatewayMode {
    #[default]
    On,
    Drain,
    Off,
}

impl GatewayMode {
    pub const fn label(self) -> &'static str {
        match self {
            GatewayMode::On => "on",
            GatewayMode::Drain => "drain",
            GatewayMode::Off => "off",
        }
    }

    fn parse(name: &str, text: &str) -> Result<GatewayMode, SettingsError> {
        match text {
            "on" => Ok(GatewayMode::On),
            "drain" => Ok(GatewayMode::Drain),
            "off" => Ok(GatewayMode::Off),
            _ => fail(format!("{name}는 on, drain, off 중 하나여야 합니다")),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct BrokerModes {
    pub kiwoom: GatewayMode,
    pub kis: GatewayMode,
}

impl BrokerModes {
    pub const fn of(self, broker: Broker) -> GatewayMode {
        match broker {
            Broker::Kiwoom => self.kiwoom,
            Broker::Kis => self.kis,
        }
    }
}

fn parse_bars_switch(name: &str, text: &str) -> Result<bool, SettingsError> {
    match text {
        "on" => Ok(true),
        "off" => Ok(false),
        _ => fail(format!("{name}는 on, off 중 하나여야 합니다")),
    }
}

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
    pub egress_ips: Vec<IpAddr>,
    pub modes: BrokerModes,
    pub bars: bool,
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
    service_env::parse_origin(text).ok_or_else(|| SettingsError(format!("{name}는 경로 없는 https 출처여야 합니다(개발용 localhost만 http)")))
}

pub fn parse_egress_ips(text: &str) -> Result<Vec<IpAddr>, SettingsError> {
    let mut ips = Vec::new();
    for part in text.split(',') {
        let trimmed = part.trim();
        let ip = trimmed.parse::<IpAddr>().map_err(|_| SettingsError("TIKK_GW_EGRESS_IPS는 쉼표로 구분한 IP 주소 목록이어야 합니다".into()))?;
        if !ips.contains(&ip) {
            ips.push(ip);
        }
    }
    Ok(ips)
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
        let egress_ips = match get("TIKK_GW_EGRESS_IPS") {
            None => Vec::new(),
            Some(text) => parse_egress_ips(text)?,
        };
        let mode = |name: &str| get(name).map_or(Ok(GatewayMode::On), |text| GatewayMode::parse(name, text));
        let modes = BrokerModes { kiwoom: mode("TIKK_GW_KIWOOM")?, kis: mode("TIKK_GW_KIS")? };
        let bars = get("TIKK_GW_BARS").map_or(Ok(true), |text| parse_bars_switch("TIKK_GW_BARS", text))?;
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
            egress_ips,
            modes,
            bars,
        })
    }
}

pub use service_env::parse_env_file;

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

#[cfg(test)]
mod tests {
    use contract::envelope::RecipientKeyId;

    use super::*;

    const NOW: i64 = 1_800_000_000;

    fn values() -> HashMap<String, String> {
        let pkcs8 = new_root_pkcs8().unwrap();
        let (key, lease) = (new_seed().unwrap(), new_seed().unwrap());
        let certificate = |recipient: u32, seed: &Seed| serde_json::to_string(&certify(&pkcs8, RecipientKeyId(recipient), seed, NOW + 90 * 86_400).unwrap()).unwrap();
        [
            ("TIKK_GW_CELL", "3".to_owned()),
            ("TIKK_GW_APP_ORIGIN", "https://tikk.trading".to_owned()),
            ("TIKK_GW_VAULT_ORIGIN", "https://vault.tikk.trading".to_owned()),
            ("TIKK_GW_TICKET_PUBLIC_KEY", contract::ticket::TicketSigner::from_seed(&[7; 32]).unwrap().public_key().to_base64url()),
            ("TIKK_GW_ROOT_PUBLIC_KEY", root_public_key(&pkcs8).unwrap().to_base64url()),
            ("TIKK_GW_KEY_SEED", encode_seed(&key).to_string()),
            ("TIKK_GW_KEY_CERTIFICATE", certificate(1, &key)),
            ("TIKK_GW_LEASE_KEY_SEED", encode_seed(&lease).to_string()),
            ("TIKK_GW_LEASE_KEY_CERTIFICATE", certificate(2, &lease)),
            ("TIKK_GW_PROOF_SEED", encode_seed(&new_seed().unwrap()).to_string()),
            ("TIKK_GW_API_URL", "http://127.0.0.1:8790".to_owned()),
            ("TIKK_GW_INTERNAL_TOKEN", "internal-token-internal-token-0123456789".to_owned()),
        ]
        .into_iter()
        .map(|(name, value)| (name.to_owned(), value))
        .collect()
    }

    fn with(values: &HashMap<String, String>, name: &str, value: &str) -> Result<GatewaySettings, SettingsError> {
        let mut changed = values.clone();
        changed.insert(name.to_owned(), value.to_owned());
        GatewaySettings::from_values(&changed, NOW)
    }

    #[test]
    fn the_modes_default_to_on_and_the_bars_switch_to_on() {
        let settings = GatewaySettings::from_values(&values(), NOW).unwrap();
        assert_eq!((settings.modes.kiwoom, settings.modes.kis, settings.bars), (GatewayMode::On, GatewayMode::On, true));
        let mut blank = values();
        blank.insert("TIKK_GW_KIWOOM".into(), "  ".into());
        blank.insert("TIKK_GW_BARS".into(), String::new());
        let settings = GatewaySettings::from_values(&blank, NOW).unwrap();
        assert_eq!((settings.modes, settings.bars), (BrokerModes::default(), true));
    }

    #[test]
    fn each_broker_mode_and_the_bars_switch_are_read_from_their_own_setting() {
        let mut all = values();
        all.insert("TIKK_GW_KIWOOM".into(), "drain".into());
        all.insert("TIKK_GW_KIS".into(), " off ".into());
        all.insert("TIKK_GW_BARS".into(), "off".into());
        let settings = GatewaySettings::from_values(&all, NOW).unwrap();
        assert_eq!((settings.modes.kiwoom, settings.modes.kis, settings.bars), (GatewayMode::Drain, GatewayMode::Off, false));
        assert_eq!((settings.modes.of(Broker::Kiwoom), settings.modes.of(Broker::Kis)), (GatewayMode::Drain, GatewayMode::Off));
    }

    #[test]
    fn any_other_value_stops_the_start_and_names_the_allowed_ones() {
        let base = values();
        for (name, value) in [("TIKK_GW_KIWOOM", "ON"), ("TIKK_GW_KIS", "pause"), ("TIKK_GW_KIWOOM", "true")] {
            let message = with(&base, name, value).err().unwrap().0;
            assert!(message.contains(name) && message.contains("on, drain, off"), "{message}");
        }
        for value in ["drain", "Off", "1"] {
            let message = with(&base, "TIKK_GW_BARS", value).err().unwrap().0;
            assert!(message.contains("TIKK_GW_BARS") && message.contains("on, off"), "{message}");
        }
    }
}
