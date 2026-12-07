#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(feature = "bench")]
mod bench;
#[cfg(test)]
mod capabilities;
mod login;
mod shell;
mod updates;

use login::LoginCoordinator;
use shell::{ConnectionCell, MAIN_WINDOW, NavigationPolicy, focus_window};
use tauri::{AppHandle, Manager};
use updates::UpdateCenter;

fn main() {
    let context = tauri::generate_context!();
    #[cfg(feature = "bench")]
    if let Some(request) = bench::requested() {
        return bench::run(request, context);
    }
    let policy = NavigationPolicy::resolve();
    let setup_policy = policy.clone();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_single_instance::init(|app, _arguments, _working_dir| focus_main_window(app)))
        .manage(policy)
        .manage(ConnectionCell::connecting())
        .manage(LoginCoordinator::default())
        .manage(UpdateCenter::default())
        .invoke_handler(tauri::generate_handler![
            shell::connection_status,
            shell::retry_connection,
            login::begin_login,
            updates::update_status,
            updates::install_update,
            updates::dismiss_update_notice,
            updates::restart_app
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
