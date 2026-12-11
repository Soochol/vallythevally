use std::collections::HashMap;
use std::time::Duration;

use tikk_server::compose::{Assembly, DEFAULT_BLOCKING_THREADS, DEFAULT_FEED_THREADS, ServerSettings, Switch};

fn map(pairs: &[(&str, &str)]) -> HashMap<String, String> {
    pairs.iter().map(|(name, value)| ((*name).to_owned(), (*value).to_owned())).collect()
}

fn account() -> HashMap<String, String> {
    map(&[
        ("TIKK_API_PUBLIC_ORIGIN", "https://tikk.example"),
        ("TIKK_API_DEV_MEMORY_STORE", "1"),
        ("TIKK_API_TICKET_SEED", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"),
        ("TIKK_API_GOOGLE_CLIENT_ID", "client"),
        ("TIKK_API_GOOGLE_CLIENT_SECRET", "secret"),
    ])
}

fn feed() -> HashMap<String, String> {
    let key = contract::ticket::TicketSigner::from_seed(&[0; 32]).unwrap().public_key().to_base64url();
    map(&[("TIKK_FEED_HUB", "1"), ("TIKK_FEED_TICKET_PUBLIC_KEY", &key), ("TIKK_FEED_TAP_DIR", "/run/tikk/hub"), ("TIKK_FEED_COLLECTOR_PLAN_DIR", "/srv/tikk/plan")])
}

fn refusal(server: &[(&str, &str)], account: HashMap<String, String>, feed: HashMap<String, String>) -> String {
    match Assembly::from_values(&map(server), account, feed) {
        Ok(_) => panic!("설정이 받아들여졌다: {server:?}"),
        Err(message) => message,
    }
}

#[test]
fn nothing_but_the_module_settings_is_needed_and_the_defaults_follow_the_design() {
    let settings = ServerSettings::from_values(&HashMap::new()).unwrap();
    assert_eq!((settings.feed, settings.edge), (Switch::On, Switch::Off));
    assert_eq!((settings.feed_threads, settings.blocking_threads, settings.stop_grace), (DEFAULT_FEED_THREADS, DEFAULT_BLOCKING_THREADS, Duration::from_secs(10)));
    assert_eq!(settings.feed_threads.get(), 2);
    assert_eq!(settings.edge_bind.to_string(), "127.0.0.1:8780");
}

#[test]
fn the_three_prefixes_come_from_one_assembly() {
    let assembly = Assembly::from_values(&HashMap::new(), account(), feed()).unwrap();
    let binds = assembly.binds();
    assert_eq!((binds.account.to_string(), binds.feed.unwrap().to_string(), binds.edge), ("127.0.0.1:8790".to_owned(), "127.0.0.1:8792".to_owned(), None));
}

#[test]
fn turning_the_feed_off_leaves_its_settings_unread() {
    let assembly = Assembly::from_values(&map(&[("TIKK_SERVER_FEED", "off")]), account(), HashMap::new()).unwrap();
    assert_eq!(assembly.binds().feed, None);
    assert!(refusal(&[], account(), HashMap::new()).contains("TIKK_FEED_"));
}

#[test]
fn a_broken_module_setting_stops_the_assembly_and_names_the_setting() {
    let mut broken = account();
    broken.remove("TIKK_API_TICKET_SEED");
    assert!(refusal(&[], broken, feed()).contains("TIKK_API_TICKET_SEED"));
    let mut broken = feed();
    broken.remove("TIKK_FEED_HUB");
    assert!(refusal(&[], account(), broken).contains("TIKK_FEED_HUB"));
}

#[test]
fn unknown_and_malformed_server_settings_are_refused() {
    assert!(refusal(&[("TIKK_SERVER_FEDE", "on")], account(), feed()).contains("TIKK_SERVER_FEDE"));
    for (name, value) in [("TIKK_SERVER_FEED", "yes"), ("TIKK_SERVER_EDGE", "1"), ("TIKK_SERVER_FEED_THREADS", "0"), ("TIKK_SERVER_BLOCKING_THREADS", "abc"), ("TIKK_SERVER_STOP_GRACE_SECS", "-1"), ("TIKK_SERVER_EDGE_BIND", "nowhere")] {
        assert!(refusal(&[(name, value)], account(), feed()).contains(name), "{name}");
    }
}

#[test]
fn edge_settings_pass_through_to_the_edge_module_untouched() {
    let settings = ServerSettings::from_values(&map(&[("TIKK_SERVER_EDGE", "on"), ("TIKK_SERVER_EDGE_WEB_DIR", "/srv/web"), ("TIKK_SERVER_EDGE_BIND", "127.0.0.1:9000")])).unwrap();
    assert_eq!(settings.edge, Switch::On);
    assert_eq!(settings.edge_bind.to_string(), "127.0.0.1:9000");
    assert_eq!(settings.edge_values.get("TIKK_SERVER_EDGE_WEB_DIR").map(String::as_str), Some("/srv/web"));
}

#[test]
fn two_modules_cannot_bind_the_same_address() {
    let mut same = feed();
    same.insert("TIKK_FEED_BIND".to_owned(), "127.0.0.1:8790".to_owned());
    assert!(refusal(&[], account(), same).contains("같은 주소"));
    assert!(refusal(&[("TIKK_SERVER_EDGE", "on"), ("TIKK_SERVER_EDGE_BIND", "127.0.0.1:8792")], account(), feed()).contains("같은 주소"));
    let mut health = feed();
    health.insert("TIKK_FEED_HEALTH_BIND".to_owned(), "127.0.0.1:8790".to_owned());
    assert!(refusal(&[], account(), health).contains("같은 주소"));
}

#[test]
fn a_wildcard_address_collides_with_a_specific_one_on_the_same_port() {
    let mut wildcard = feed();
    wildcard.insert("TIKK_FEED_BIND".to_owned(), "0.0.0.0:8790".to_owned());
    assert!(refusal(&[], account(), wildcard).contains("같은 주소"));
}

#[test]
fn different_ports_on_the_same_host_are_fine() {
    let mut moved = feed();
    moved.insert("TIKK_FEED_BIND".to_owned(), "0.0.0.0:9792".to_owned());
    Assembly::from_values(&map(&[("TIKK_SERVER_EDGE", "on")]), account(), moved).unwrap();
}
