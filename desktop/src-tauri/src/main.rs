#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(feature = "bench")]
mod bench;
#[cfg(test)]
mod capabilities;
mod kis_bridge;
mod login;
mod shell;
mod updates;

use login::LoginCoordinator;
use shell::{ConnectionCell, MAIN_WINDOW, NavigationPolicy, focus_window};
use tauri::{AppHandle, Manager};
use updates::UpdateCenter;

fn main() {
    #[cfg(debug_assertions)]
    if std::env::var_os("TIKK_DESKTOP_BRIDGE_ONLY").is_some() {
        let policy = NavigationPolicy::resolve();
        let bridge = kis_bridge::start_from_policy(&policy).expect("한투 다리를 시작할 수 없습니다");
        println!("{}", serde_json::json!({ "port": bridge.port(), "ticket": bridge.ticket() }));
        let mut sink = Vec::new();
        let _ = std::io::Read::read_to_end(&mut std::io::stdin(), &mut sink);
        return;
    }
    let context = tauri::generate_context!();
    #[cfg(feature = "bench")]
    if let Some(request) = bench::requested() {
        return bench::run(request, context);
    }
    let policy = NavigationPolicy::resolve();
    let bridge = kis_bridge::start_from_policy(&policy).expect("한투 다리를 시작할 수 없습니다");
    let setup_policy = policy.clone();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_single_instance::init(|app, _arguments, _working_dir| focus_main_window(app)))
        .manage(policy)
        .manage(bridge)
        .manage(ConnectionCell::connecting())
        .manage(LoginCoordinator::default())
        .manage(UpdateCenter::default())
        .invoke_handler(tauri::generate_handler![
            shell::connection_status,
            shell::retry_connection,
            login::begin_login,
            kis_bridge::shell_info,
            updates::update_status,
            updates::install_update,
            updates::dismiss_update_notice
        ])
        .setup(move |app| {
            shell::open_main_window(app.handle(), setup_policy)?;
            updates::start(app.handle());
            Ok(())
        })
        .build(context)
        .expect("Tauri 앱을 만들 수 없습니다");
    app.run(|_, _| {});
}

fn focus_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        focus_window(&window);
    }
}
