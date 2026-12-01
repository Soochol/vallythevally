use api::settings::Settings;
use std::collections::HashMap;

fn values(extra: &[(&str, &str)]) -> HashMap<String, String> {
    let base = [
        ("TIKK_API_PUBLIC_ORIGIN", "https://tikk.example"),
        ("TIKK_API_DEV_MEMORY_STORE", "1"),
        ("TIKK_API_TICKET_SEED", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"),
        ("TIKK_API_GOOGLE_CLIENT_ID", "client"),
        ("TIKK_API_GOOGLE_CLIENT_SECRET", "secret"),
    ];
    base.iter().chain(extra).map(|(key, value)| (key.to_string(), value.to_string())).collect()
}

fn refusal(extra: &[(&str, &str)]) -> String {
    match Settings::from_values(&values(extra)) {
        Ok(_) => panic!("설정이 받아들여졌다: {extra:?}"),
        Err(error) => error.to_string(),
    }
}

#[test]
fn the_operator_kiwoom_key_comes_as_a_pair_with_the_shared_folder() {
    let shared = ("TIKK_API_SHARED_DIR", "/srv/shared");
    let settings = Settings::from_values(&values(&[shared, ("TIKK_API_KIWOOM_APP_KEY", "app"), ("TIKK_API_KIWOOM_APP_SECRET", "hidden")])).unwrap();
    let key = settings.operator_kiwoom.expect("운영자 키");
    assert_eq!((key.app_key.expose(), key.app_secret.expose()), ("app", "hidden"));
    assert!(Settings::from_values(&values(&[shared])).unwrap().operator_kiwoom.is_none());
    assert!(refusal(&[shared, ("TIKK_API_KIWOOM_APP_KEY", "app")]).contains("TIKK_API_KIWOOM_APP_SECRET"));
    assert!(refusal(&[shared, ("TIKK_API_KIWOOM_APP_SECRET", "hidden")]).contains("TIKK_API_KIWOOM_APP_KEY"));
    assert!(refusal(&[("TIKK_API_KIWOOM_APP_KEY", "app"), ("TIKK_API_KIWOOM_APP_SECRET", "hidden")]).contains("TIKK_API_SHARED_DIR"));
}
