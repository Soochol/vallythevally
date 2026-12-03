use std::collections::HashMap;

use broker_gw::settings::{GatewaySettings, MIN_CERTIFICATE_LEFT_SECS, certify, encode_seed, new_root_pkcs8, new_seed, parse_env_file, parse_origin, root_public_key};
use contract::envelope::RecipientKeyId;

const NOW: i64 = 1_800_000_000;
const TOKEN: &str = "internal-token-internal-token-0123456789";

struct Fixture {
    values: HashMap<String, String>,
    pkcs8: Vec<u8>,
}

fn fixture() -> Fixture {
    let pkcs8 = new_root_pkcs8().unwrap().to_vec();
    let (key, lease) = (new_seed().unwrap(), new_seed().unwrap());
    let certificate = |recipient: u32, seed| serde_json::to_string(&certify(&pkcs8, RecipientKeyId(recipient), seed, NOW + 90 * 86_400).unwrap()).unwrap();
    let values = [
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
        ("TIKK_GW_API_URL", "http://127.0.0.1:8790/".to_owned()),
        ("TIKK_GW_INTERNAL_TOKEN", TOKEN.to_owned()),
    ]
    .into_iter()
    .map(|(name, value)| (name.to_owned(), value))
    .collect();
    Fixture { values, pkcs8 }
}

fn error(values: &HashMap<String, String>) -> String {
    match GatewaySettings::from_values(values, NOW) {
        Ok(_) => panic!("설정이 받아들여졌다"),
        Err(error) => error.0,
    }
}

#[test]
fn a_full_env_builds_a_cell_whose_keys_match_their_root_signed_certificates() {
    let f = fixture();
    let settings = GatewaySettings::from_values(&f.values, NOW).unwrap();
    assert_eq!((settings.cell.id.0, settings.bind.to_string(), settings.api_url.as_str()), (3, "127.0.0.1:8791".to_owned(), "http://127.0.0.1:8790"));
    assert_eq!(settings.key.key().public_key(), settings.key.certificate.public_key);
    let root = root_public_key(&f.pkcs8).unwrap();
    assert!(settings.key.certificate.verify(&root, NOW));
    assert!(settings.lease_key.as_ref().unwrap().certificate.verify(&root, NOW));
    assert_eq!(settings.internal_token.expose(), TOKEN);
}

#[test]
fn certificates_from_another_root_for_another_seed_or_near_expiry_are_refused() {
    let f = fixture();
    let mut other_root = f.values.clone();
    other_root.insert("TIKK_GW_ROOT_PUBLIC_KEY".into(), root_public_key(&new_root_pkcs8().unwrap()).unwrap().to_base64url());
    assert!(error(&other_root).contains("TIKK_GW_KEY_CERTIFICATE"));

    let mut swapped = f.values.clone();
    swapped.insert("TIKK_GW_KEY_SEED".into(), f.values["TIKK_GW_LEASE_KEY_SEED"].clone());
    assert!(error(&swapped).contains("공개키"));

    let mut same_recipient = f.values.clone();
    let lease = broker_gw::settings::parse_seed("x", &f.values["TIKK_GW_LEASE_KEY_SEED"]).unwrap();
    same_recipient.insert("TIKK_GW_LEASE_KEY_CERTIFICATE".into(), serde_json::to_string(&certify(&f.pkcs8, RecipientKeyId(1), &lease, NOW + 90 * 86_400).unwrap()).unwrap());
    assert!(error(&same_recipient).contains("recipient"));

    let key = broker_gw::settings::parse_seed("x", &f.values["TIKK_GW_KEY_SEED"]).unwrap();
    let mut short = f.values.clone();
    short.insert("TIKK_GW_KEY_CERTIFICATE".into(), serde_json::to_string(&certify(&f.pkcs8, RecipientKeyId(1), &key, NOW + MIN_CERTIFICATE_LEFT_SECS - 1).unwrap()).unwrap());
    assert!(error(&short).contains("7일"));
}

#[test]
fn missing_or_malformed_values_name_the_variable_without_echoing_secrets() {
    let f = fixture();
    for name in ["TIKK_GW_CELL", "TIKK_GW_KEY_SEED", "TIKK_GW_PROOF_SEED", "TIKK_GW_API_URL", "TIKK_GW_INTERNAL_TOKEN", "TIKK_GW_ROOT_PUBLIC_KEY"] {
        let mut values = f.values.clone();
        values.remove(name);
        assert!(error(&values).contains(name), "{name}");
    }
    let mut half_lease = f.values.clone();
    half_lease.remove("TIKK_GW_LEASE_KEY_CERTIFICATE");
    assert!(error(&half_lease).contains("함께"));
    let mut no_lease = f.values.clone();
    no_lease.remove("TIKK_GW_LEASE_KEY_SEED");
    no_lease.remove("TIKK_GW_LEASE_KEY_CERTIFICATE");
    assert!(GatewaySettings::from_values(&no_lease, NOW).unwrap().lease_key.is_none());

    let secret_seed = f.values["TIKK_GW_PROOF_SEED"].clone();
    let mut short_seed = f.values.clone();
    short_seed.insert("TIKK_GW_PROOF_SEED".into(), secret_seed[..20].to_owned());
    let message = error(&short_seed);
    assert!(message.contains("32바이트") && !message.contains(&secret_seed[..20]));
    let mut short_token = f.values.clone();
    short_token.insert("TIKK_GW_INTERNAL_TOKEN".into(), "short".into());
    assert!(!error(&short_token).contains("short"));
    let mut zero_capacity = f.values.clone();
    zero_capacity.insert("TIKK_GW_CELL_CAPACITY".into(), "0".into());
    assert!(error(&zero_capacity).contains("TIKK_GW_CELL_CAPACITY"));
}

#[test]
fn origins_are_bare_https_except_local_development() {
    for good in ["https://tikk.trading", "https://vault.tikk.trading:8443", "http://localhost:5173", "http://127.0.0.1:8790"] {
        assert!(parse_origin("o", good).is_ok(), "{good}");
    }
    for bad in ["http://tikk.trading", "https://tikk.trading/", "https://tikk.trading/app", "https://", "tikk.trading", "http://localhost.evil.example", "https://a@b"] {
        assert!(parse_origin("o", bad).is_err(), "{bad}");
    }
}

#[test]
fn env_files_skip_comments_and_keep_values_with_equals_signs() {
    let values = parse_env_file("# 셀 3\nTIKK_GW_CELL = 3\n\nTIKK_GW_KEY_CERTIFICATE={\"a\":\"b=c\"}\n");
    assert_eq!(values.get("TIKK_GW_CELL").map(String::as_str), Some("3"));
    assert_eq!(values.get("TIKK_GW_KEY_CERTIFICATE").map(String::as_str), Some("{\"a\":\"b=c\"}"));
    assert_eq!(values.len(), 2);
}

#[test]
fn egress_ips_are_optional_deduplicated_and_validated() {
    let f = fixture();
    assert!(GatewaySettings::from_values(&f.values, NOW).unwrap().egress_ips.is_empty());

    let mut with_ips = f.values.clone();
    with_ips.insert("TIKK_GW_EGRESS_IPS".into(), " 203.0.113.10 , 198.51.100.7, 203.0.113.10 , 2001:db8::1 ".into());
    let parsed = GatewaySettings::from_values(&with_ips, NOW).unwrap().egress_ips;
    let rendered: Vec<String> = parsed.iter().map(ToString::to_string).collect();
    assert_eq!(rendered, vec!["203.0.113.10", "198.51.100.7", "2001:db8::1"]);

    for bad in ["not-an-ip", "203.0.113.10,", "203.0.113.10, ,198.51.100.7", "203.0.113.10:443"] {
        let mut invalid = f.values.clone();
        invalid.insert("TIKK_GW_EGRESS_IPS".into(), bad.into());
        assert!(error(&invalid).contains("TIKK_GW_EGRESS_IPS"), "{bad}");
    }
}
