#[cfg(test)]
mod tests {
    const GENERATED_PERMISSIONS: &str = concat!(env!("OUT_DIR"), "/acl-manifests.json");
    const GENERATED_CAPABILITIES: &str = concat!(env!("OUT_DIR"), "/capabilities.json");
    use std::fs;
    use std::path::Path;

    fn source(relative: &str) -> std::path::PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join(relative)
    }

    #[cfg(not(feature = "bench"))]
    #[test]
    fn the_default_build_has_no_measurement_command_in_its_permissions_or_capabilities() {
        let permissions = fs::read_to_string(GENERATED_PERMISSIONS).unwrap();
        let capabilities = fs::read_to_string(GENERATED_CAPABILITIES).unwrap();
        assert!(!permissions.contains("bench"), "기본 빌드가 만든 권한 목록에 측정 명령이 있습니다");
        assert!(!capabilities.contains("bench"), "기본 빌드의 capabilities에 측정 권한이 있습니다");
    }

    #[cfg(feature = "bench")]
    #[test]
    fn the_bench_build_declares_the_command_permission_but_no_build_time_capability_grants_it() {
        assert!(fs::read_to_string(GENERATED_PERMISSIONS).unwrap().contains("allow-bench-stream"));
        assert!(!fs::read_to_string(GENERATED_CAPABILITIES).unwrap().contains("bench"));
    }

    #[test]
    fn no_capability_file_or_window_config_in_the_source_tree_names_the_measurement() {
        assert!(!fs::read_to_string(source("tauri.conf.json")).unwrap().contains("bench"), "tauri.conf.json");
        if let Ok(folder) = fs::read_dir(source("capabilities")) {
            for file in folder.flatten() {
                assert!(!fs::read_to_string(file.path()).unwrap().contains("bench"), "{}", file.path().display());
            }
        }
    }

    #[test]
    fn built_in_capabilities_separate_local_commands_from_the_remote_app_origin() {
        let capabilities: serde_json::Value = serde_json::from_str(&fs::read_to_string(GENERATED_CAPABILITIES).unwrap()).unwrap();
        let entries = capabilities.as_object().expect("capabilities.json은 객체입니다");
        assert_eq!(entries.len(), 2, "권한 파일은 local과 remote 둘뿐이어야 합니다: {:?}", entries.keys().collect::<Vec<_>>());

        let local = &entries["local"];
        assert!(local.get("remote").is_none() || local["remote"].is_null(), "local capability에 원격 출처가 있습니다");
        assert_eq!(local["windows"], serde_json::json!(["main", "update"]));
        assert_eq!(
            local["permissions"],
            serde_json::json!([
                "allow-connection-status",
                "allow-retry-connection",
                "allow-update-status",
                "allow-install-update",
                "allow-dismiss-update-notice",
                "allow-restart-app"
            ])
        );

        let remote = &entries["remote"];
        assert_eq!(remote["local"], serde_json::json!(false));
        assert_eq!(remote["windows"], serde_json::json!(["main", "window-*"]));
        assert_eq!(remote["remote"]["urls"], serde_json::json!(["https://tikk.trading/*"]));
        assert_eq!(remote["permissions"], serde_json::json!(["allow-begin-login", "allow-shell-info"]));
    }

    #[test]
    fn the_runtime_capability_reaches_only_the_loopback_origin_and_only_the_measurement_command() {
        let capability: serde_json::Value = serde_json::from_str(include_str!("../../bench/capability.json")).unwrap();
        assert_eq!(capability["remote"]["urls"], serde_json::json!(["http://127.0.0.1:*/*"]));
        assert_eq!(capability["permissions"], serde_json::json!(["allow-bench-stream"]));
    }
}
