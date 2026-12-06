//! veilanon Ã¢â‚¬â€ Privacy-first, open-source desktop communication platform
//! Copyright Ã‚Â© 2026 aegisSoft Ã¢â‚¬â€ https://www.aegissoft.com.tr/
//! AGPL-3.0 License Ã¢â‚¬â€ https://github.com/MrSpy00/veilanon
//!
//! Security boundary: ALL cryptographic operations, key management,
//! local encrypted storage, and sensitive network logic MUST remain
//! in this Rust core. The UI (WebView) ONLY communicates via narrow,
//! schema-validated IPC commands.

mod commands;
mod config;
mod crypto;
mod db;
mod error;
mod models;
mod network;
mod secrets;
mod state;

use commands::{activity, auth, bots, soundboard, watch, crypto as crypto_cmd, files, gifs, logging, media, media_cards, media_scrape, messages, mls, privacy_tools, settings, social, spaces, translate, updater};
use state::AppState;
use tauri::{Emitter, Manager};
use tracing::info;
use tracing_subscriber::prelude::*;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Load .env from multiple candidate locations (working directory, parent directory, executable directory).
    // Values are consumed by std::env::var readers; nothing is logged.
    dotenvy::dotenv().ok();
    dotenvy::from_path(std::path::Path::new("..").join(".env")).ok();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            dotenvy::from_path(parent.join(".env")).ok();
        }
    }

    init_logging();

    tauri::Builder::default()
        // Ã¢â€â‚¬Ã¢â€â‚¬ Plugins Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![]),
        ))
        .plugin(tauri_plugin_deep_link::init())
        // Tek ÃƒÂ¶rnek: ikinci bir baÃ…Å¸latmada (ÃƒÂ¶rn. `ldchat://` deep link) yeni
        // pencere aÃƒÂ§Ã„Â±lmaz; pencere ÃƒÂ¶ne getirilir ve URL mevcut ÃƒÂ¶rneÃ„Å¸e iletilir.
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
            for arg in argv {
                if arg.starts_with("ldchat://") || arg.starts_with("veilanon://") || arg.contains("veilanon.com") {
                    let _ = app.emit("deep-link://new-url", vec![arg.clone()]);
                    let _ = app.emit("plugin:deep-link|new-url", vec![arg]);
                    break;
                }
            }
        }))
        // Ã¢â€â‚¬Ã¢â€â‚¬ Application State Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
        .setup(|app| {
            let app_state = AppState::new(app.handle().clone())?;
            app.manage(app_state);
            info!("LD Chat setup complete");

            // `register_all` Windows registry + Linux xdg-mime ÃƒÂ¼zerinde
            // `ldchat://`'yu OS handler olarak kaydeder; sadece `init()` yetmez.
            #[cfg(any(windows, target_os = "linux"))]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                if let Err(e) = app.deep_link().register_all() {
                    tracing::warn!(
                        "LD Chat: failed to register ldchat:// scheme at runtime: {e}"
                    );
                } else {
                    info!("ldchat:// scheme registered for current user");
                }
            }

            // Ã…Âifreli secrets store (OS keychain korumalÃ„Â±) + bir kerelik .env migration'Ã„Â±.
            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::path::PathBuf::from("."));
            secrets::init(&data_dir);

            // Ã„Â°lk ÃƒÂ¶rnek bir deep link URL'siyle baÃ…Å¸latÃ„Â±ldÃ„Â±ysa (Windows/Linux'ta
            // CLI argÃƒÂ¼manÃ„Â± olarak gelir) arayÃƒÂ¼ze ilet Ã¢â‚¬â€ frontend onOpenUrl ile
            // yakalar. KÃ„Â±sa gecikme, WebView dinleyicisinin hazÃ„Â±r olmasÃ„Â±nÃ„Â±
            // garanti eder (event kaÃƒÂ§arsa kullanÃ„Â±cÃ„Â± baÃ„Å¸lantÃ„Â±yÃ„Â± yine de kopyalar).
            let mut first_url: Option<String> = None;
            for arg in std::env::args().skip(1) {
                if arg.starts_with("ldchat://") || arg.starts_with("veilanon://") || arg.contains("veilanon.com") {
                    first_url = Some(arg);
                    break;
                }
            }
            if let Some(url) = first_url {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_millis(600)).await;
                    let _ = handle.emit("deep-link://new-url", vec![url.clone()]);
                    let _ = handle.emit("plugin:deep-link|new-url", vec![url]);
                });
            }

            // WebView2 media permissions (Windows): auto-allow microphone,
            // camera and screen capture so the WebView2 permission dialog never
            // appears Ã¢â‚¬â€ the app owns these choices via its settings UI.
            #[cfg(windows)]
            {
                if let Some(window) = app.get_webview_window("main") {
                    use webview2_com::Microsoft::Web::WebView2::Win32::{
                        COREWEBVIEW2_PERMISSION_KIND, COREWEBVIEW2_PERMISSION_KIND_CAMERA,
                        COREWEBVIEW2_PERMISSION_KIND_MICROPHONE,
                        COREWEBVIEW2_PERMISSION_STATE_ALLOW,
                        ICoreWebView2SetPermissionStateCompletedHandler, ICoreWebView2Profile6,
                        ICoreWebView2_13,
                    };
                    use webview2_com::PermissionRequestedEventHandler;
                    use windows_core::Interface;

                    // webview2-com-sys 0.38.2, ekran yakalama sabitlerini henÃƒÂ¼z
                    // ÃƒÂ¼retmez (SDK 1.0.2792+); resmi CoreWebView2PermissionKind
                    // numaralarÃ„Â± kullanÃ„Â±lÃ„Â±r: 15=SCREEN_CAPTURE, 16=WITH_AUDIO,
                    // 17=WITHOUT_AUDIO. Yeni SDK'larla eÃ…Å¸leÃ…Å¸ir.
                    const COREWEBVIEW2_PERMISSION_KIND_SCREEN_CAPTURE: COREWEBVIEW2_PERMISSION_KIND =
                        COREWEBVIEW2_PERMISSION_KIND(15);
                    const COREWEBVIEW2_PERMISSION_KIND_SCREEN_CAPTURE_WITH_AUDIO: COREWEBVIEW2_PERMISSION_KIND =
                        COREWEBVIEW2_PERMISSION_KIND(16);
                    const COREWEBVIEW2_PERMISSION_KIND_SCREEN_CAPTURE_WITHOUT_AUDIO: COREWEBVIEW2_PERMISSION_KIND =
                        COREWEBVIEW2_PERMISSION_KIND(17);

                    let _ = window.with_webview(move |webview| {
                        let controller = webview.controller();
                        unsafe {
                            if let Ok(core) = controller.CoreWebView2() {
                                // TarayÃ„Â±cÃ„Â± otomatik doldurma ("kaydedilmiÃ…Å¸ bilgiler")
                                // ve parola kaydÃ„Â± asla gÃƒÂ¶sterilmez Ã¢â‚¬â€ uygulama kendi
                                // kimlik akÃ„Â±Ã…Å¸Ã„Â±nÃ„Â± kullanÃ„Â±r.
                                if let Ok(core13) = core.cast::<ICoreWebView2_13>() {
                                    if let Ok(profile) = core13.Profile() {
                                        if let Ok(p6) = profile.cast::<ICoreWebView2Profile6>() {
                                            p6.SetIsGeneralAutofillEnabled(false).ok();
                                            p6.SetIsPasswordAutosaveEnabled(false).ok();
                                        }
                                        // Ã„Â°zinler uygulama orijini iÃƒÂ§in kalÃ„Â±cÃ„Â± ÃƒÂ¶nceden tanÃ„Â±mlanÃ„Â±r.
                                        if let Ok(p7) =
                                            profile.cast::<webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Profile7>()
                                        {
                                            for origin in ["http://localhost:1420", "http://tauri.localhost"] {
                                                let _ = p7.SetPermissionState(
                                                    COREWEBVIEW2_PERMISSION_KIND_MICROPHONE,
                                                    &windows_core::HSTRING::from(origin),
                                                    COREWEBVIEW2_PERMISSION_STATE_ALLOW,
                                                    None::<&ICoreWebView2SetPermissionStateCompletedHandler>,
                                                );
                                                let _ = p7.SetPermissionState(
                                                    COREWEBVIEW2_PERMISSION_KIND_CAMERA,
                                                    &windows_core::HSTRING::from(origin),
                                                    COREWEBVIEW2_PERMISSION_STATE_ALLOW,
                                                    None::<&ICoreWebView2SetPermissionStateCompletedHandler>,
                                                );
                                            }
                                        }
                                    }
                                }
                                let handler = PermissionRequestedEventHandler::create(Box::new(
                                    |_, args| {
                                        let Some(args) = args else { return Ok(()) };
                                        let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
                                        args.PermissionKind(&mut kind)?;
                                        if kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE
                                            || kind == COREWEBVIEW2_PERMISSION_KIND_CAMERA
                                            || kind == COREWEBVIEW2_PERMISSION_KIND_SCREEN_CAPTURE
                                            || kind == COREWEBVIEW2_PERMISSION_KIND_SCREEN_CAPTURE_WITH_AUDIO
                                            || kind == COREWEBVIEW2_PERMISSION_KIND_SCREEN_CAPTURE_WITHOUT_AUDIO
                                        {
                                            args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW)?;
                                        }
                                        Ok(())
                                    },
                                ));
                                let mut token: i64 = 0;
                                let _ = core.add_PermissionRequested(&handler, &mut token);
                            }
                        }
                    });
                }
            }

            // Background tasks: offline-queue flush, expired-message purge and
            // realtime connection. Setup is synchronous: tokio::spawn panics
            // here ("no reactor"); tauri::async_runtime::spawn runs on Tauri's
            // own Tokio runtime.
            let flush_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let mut interval = tokio::time::interval(std::time::Duration::from_secs(20));
                loop {
                    interval.tick().await;
                    let Some(state) = flush_handle.try_state::<AppState>() else {
                        continue;
                    };
                    let Some((device_id, sender_id)) = ({
                        let identity = state.get_or_restore_identity().await;
                        identity.as_ref().map(|i| (i.device_id, i.id))
                    }) else {
                        continue;
                    };
                    // Snapshot the API client and drop the network read guard before
                    // the HTTP loop: holding it would block token refresh
                    // (`network.write()`) for the whole flush.
                    let (db, api) = {
                        let network = state.network.read().await;
                        let api = network.api_snapshot();
                        (state.db.read().await, api)
                    };
                    let _ = crate::network::NetworkManager::flush_offline_queue_with(
                        api, &db, device_id, sender_id,
                    )
                    .await;
                    drop(db);
                    messages::purge_expired(&state).await;
                    messages::flush_pending_dm_messages(&state).await;
                    messages::flush_pending_mls_messages(&state).await;
                }
            });

            let rt_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let Some(state) = rt_handle.try_state::<AppState>() else {
                    return;
                };
                let realtime = state.network.read().await.realtime.clone();
                let _ = realtime.run(rt_handle).await;
            });

            // Token refresh loop: refresh Supabase JWT every 50 minutes
            let refresh_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let mut interval = tokio::time::interval(std::time::Duration::from_secs(50 * 60));
                loop {
                    interval.tick().await;
                    let Some(state) = refresh_handle.try_state::<AppState>() else {
                        continue;
                    };
                    if state.supabase_refresh_token.read().await.is_none() {
                        continue;
                    }
                    // Process-wide single-flight: never race a 401-driven refresh
                    // for the same one-time refresh token.
                    let _ = tokio::time::timeout(
                        std::time::Duration::from_secs(15),
                        crate::commands::auth::force_refresh_supabase_session(&state),
                    )
                    .await;
                }
            });

            // Ã¢â€â‚¬Ã¢â€â‚¬ Presence Heartbeat Ã¢â‚¬â€ sends "online" presence every 30s Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
            // Without a heartbeat, if the Supabase realtime connection drops
            // and reconnects, other clients won't see our presence again until
            // the next message. This ensures presence is always fresh.
            let presence_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                // Give the app a moment to authenticate before starting heartbeat
                tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                let mut interval = tokio::time::interval(std::time::Duration::from_secs(30));
                loop {
                    interval.tick().await;
                    let Some(state) = presence_handle.try_state::<AppState>() else { continue };
                    let identity = state.get_or_restore_identity().await;
                    let Some(identity) = identity else { continue };

                    // Broadcast heartbeat via Supabase realtime presence channel
                    // Frontend handles the actual Supabase presence track() call via emit
                    let _ = presence_handle.emit("presence:heartbeat", serde_json::json!({
                        "userId": identity.id.to_string(),
                        "username": identity.username,
                        "status": "online",
                        "timestamp": chrono::Utc::now().to_rfc3339()
                    }));
                }
            });

            // Ã¢â€â‚¬Ã¢â€â‚¬ System Tray Icon Setup (Tauri v2) Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
            use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem};
            use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

            let show_item = MenuItemBuilder::with_id("show", "LD Chat'i AÃƒÂ§").build(app)?;
            let sep1 = PredefinedMenuItem::separator(app)?;
            let status_online = MenuItemBuilder::with_id("status_online", "ÄŸÅ¸Å¸Â¢ Ãƒâ€¡evrimiÃƒÂ§i").build(app)?;
            let status_away = MenuItemBuilder::with_id("status_away", "ÄŸÅ¸Å¸Â¡ BoÃ…Å¸ta").build(app)?;
            let status_dnd = MenuItemBuilder::with_id("status_dnd", "ÄŸÅ¸â€Â´ RahatsÃ„Â±z Etmeyin").build(app)?;
            let status_invisible = MenuItemBuilder::with_id("status_invisible", "Ã¢Å¡Âª GÃƒÂ¶rÃƒÂ¼nmez").build(app)?;
            let sep2 = PredefinedMenuItem::separator(app)?;
            let mute_item = MenuItemBuilder::with_id("toggle_mute", "ÄŸÅ¸Ââ„¢ Mikrofonu Sustur / AÃƒÂ§").build(app)?;
            let deafen_item = MenuItemBuilder::with_id("toggle_deafen", "ÄŸÅ¸ÂÂ§ KulaklÃ„Â±Ã„Å¸Ã„Â± Kapat / AÃƒÂ§").build(app)?;
            let leave_voice_item = MenuItemBuilder::with_id("leave_voice", "ÄŸÅ¸â€œÂ Sesten AyrÃ„Â±l").build(app)?;
            let settings_item = MenuItemBuilder::with_id("settings", "Ã¢Å¡â„¢Ã¯Â¸Â Ayarlar").build(app)?;
            let sep3 = PredefinedMenuItem::separator(app)?;
            let quit_item = MenuItemBuilder::with_id("quit", "Ã¢ÂÅ’ Ãƒâ€¡Ã„Â±kÃ„Â±Ã…Å¸").build(app)?;

            let tray_menu = MenuBuilder::new(app)
                .item(&show_item)
                .item(&sep1)
                .item(&status_online)
                .item(&status_away)
                .item(&status_dnd)
                .item(&status_invisible)
                .item(&sep2)
                .item(&mute_item)
                .item(&deafen_item)
                .item(&leave_voice_item)
                .item(&settings_item)
                .item(&sep3)
                .item(&quit_item)
                .build()?;

            // Kapatma (X) uygulamayÃ„Â± sonlandÃ„Â±rmaz: pencere tepsiye kÃƒÂ¼ÃƒÂ§ÃƒÂ¼lÃƒÂ¼r.
            // GerÃƒÂ§ek ÃƒÂ§Ã„Â±kÃ„Â±Ã…Å¸ yalnÃ„Â±zca tepsi menÃƒÂ¼sÃƒÂ¼ndeki "Ãƒâ€¡Ã„Â±kÃ„Â±Ã…Å¸" ile olur.
            if let Some(main_window) = app.get_webview_window("main") {
                let window_for_close = main_window.clone();
                main_window.on_window_event(move |event| {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        let _ = window_for_close.hide();
                        let _ = window_for_close.app_handle().emit("window:hidden-to-tray", ());
                    }
                });
            }

            let app_icon = app.default_window_icon().cloned().unwrap();
            let _tray = TrayIconBuilder::with_id("main-tray")
                .icon(app_icon)
                .menu(&tray_menu)
                .show_menu_on_left_click(false)
                .tooltip("LD Chat")
                .on_menu_event(|app, event| {
                    match event.id().as_ref() {
                        "show" => {
                            if let Some(window) = app.get_webview_window("main") {
                                let _ = window.show();
                                let _ = window.unminimize();
                                let _ = window.set_focus();
                            }
                        }
                        "status_online" => {
                            let _ = app.emit("tray:set-presence", "online");
                        }
                        "status_away" => {
                            let _ = app.emit("tray:set-presence", "away");
                        }
                        "status_dnd" => {
                            let _ = app.emit("tray:set-presence", "dnd");
                        }
                        "status_invisible" => {
                            let _ = app.emit("tray:set-presence", "invisible");
                        }
                        "toggle_mute" => {
                            let _ = app.emit("tray:toggle-mute", ());
                        }
                        "toggle_deafen" => {
                            let _ = app.emit("tray:toggle-deafen", ());
                        }
                        "leave_voice" => {
                            let _ = app.emit("tray:leave-voice", ());
                        }
                        "settings" => {
                            if let Some(window) = app.get_webview_window("main") {
                                let _ = window.show();
                                let _ = window.unminimize();
                                let _ = window.set_focus();
                            }
                            let _ = app.emit("tray:open-settings", "account");
                        }
                        "quit" => {
                            app.exit(0);
                        }
                        _ => {}
                    }
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(window) = app.get_webview_window("main") {
                            let is_visible = window.is_visible().unwrap_or(false);
                            let is_minimized = window.is_minimized().unwrap_or(false);
                            if !is_visible || is_minimized {
                                let _ = window.show();
                                let _ = window.unminimize();
                                let _ = window.set_focus();
                            } else {
                                let _ = window.set_focus();
                            }
                        }
                    }
                })
                .build(app)?;

            Ok(())
        })
        // Ã¢â€â‚¬Ã¢â€â‚¬ IPC Commands (narrow surface Ã¢â‚¬â€ no raw key/plaintext exposure) Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
        .invoke_handler(tauri::generate_handler![
            // Auth
            auth::create_identity,
            auth::login_with_credentials,
            auth::load_identity,
            auth::try_auto_unlock,
            auth::set_auto_unlock,
            auth::has_auto_unlock,
            auth::recover_identity,
            auth::get_identity_hint,
            auth::verify_passphrase,
            auth::sign_out,
            auth::get_recovery_code,
            auth::verify_recovery_code,
            auth::get_device_info,
            auth::list_sessions,
            auth::revoke_session,
            auth::update_profile,
            auth::check_username_available,
            auth::set_avatar,
            auth::set_banner,
            auth::get_avatar,
            auth::reset_identity,
            // Crypto
            crypto_cmd::generate_keypair,
            crypto_cmd::sign_message,
            crypto_cmd::verify_signature,
            crypto_cmd::get_public_key,
            crypto_cmd::fingerprint,
            // Messages
            messages::send_message,
            messages::load_messages,
            messages::sync_messages,
            messages::edit_message,
            messages::delete_message,
            messages::purge_channel_messages,
            messages::clear_channel_messages,
            messages::add_reaction,
            messages::remove_reaction,
            messages::pin_message,
            messages::unpin_message,
            messages::mark_as_read,
            messages::get_pinned_messages,
            messages::search_messages,
            // Media
            media::join_voice_channel,
            media::leave_voice_channel,
            media::get_livekit_token,
            media::start_screen_share,
            media::stop_screen_share,
            media::set_audio_device,
            media::set_video_device,
            media::toggle_mute,
            media::toggle_camera,
            media::broadcast_voice_state,
            media::broadcast_call_signal,
            media::read_image_as_base64,
            // Files
            files::upload_file,
            files::upload_bytes,
            files::download_file,
            files::delete_file,
            files::get_file_info,
            files::get_file_data_url,
            files::write_text_file_user,
            // Settings
            settings::get_settings,
            settings::update_settings,
            settings::network_reconnect,
            bots::bot_api_request,
            settings::get_about_info,
            settings::set_startup_behavior,
            settings::export_data,
            settings::import_data,
            settings::clear_local_data,
            // Spaces
            spaces::spaces_list,
            spaces::spaces_create,
            spaces::spaces_update,
            spaces::spaces_transfer_ownership,
            spaces::spaces_set_banner,
            spaces::spaces_set_icon,
            spaces::spaces_set_custom_link,
            spaces::spaces_delete,
            spaces::spaces_leave,
            spaces::channels_list,
            spaces::channels_create,
            spaces::channels_update,
            spaces::channels_reorder,
            spaces::channels_delete,
            spaces::roles_list,
            spaces::roles_create,
            spaces::roles_update,
            spaces::roles_delete,
            spaces::roles_reorder,
            spaces::space_banner,
            soundboard::soundboard_stats,
            soundboard::soundboard_register_play,
            soundboard::soundboard_toggle_favorite,
            soundboard::soundboard_favorites,
            soundboard::fetch_myinstants,
            watch::resolve_watch_media,
            auth::banner_public_url,
            spaces::channels_update_overrides,
            spaces::channels_get_overrides,
            spaces::invites_create,
            spaces::invites_list,
            spaces::invites_revoke,
            spaces::invites_redeem,
            spaces::members_list,
            spaces::members_update,
            spaces::spaces_kick_member,
            spaces::spaces_ban_member,
            spaces::spaces_unban_member,
            spaces::spaces_timeout_member,
            spaces::spaces_bans_list,
            spaces::spaces_search_public,
            spaces::spaces_join_public,
            // Social
            social::friends_add,
            social::friends_accept,
            social::friends_reject,
            social::friends_cancel,
            social::friends_remove,
            social::friends_block,
            social::friends_unblock,
            social::friends_list,
            social::dm_open,
            social::dm_list,
            social::group_dm_create,
            social::channel_members_list,
            social::presence_update,
            social::typing_set,
            activity::get_local_activity,
            activity::broadcast_activity,
            social::get_user_profile,
            social::refresh_profile,
            social::resolve_username,
            social::get_mutual_spaces,
            social::get_mutual_friends,
            // Diagnostics
            logging::log_client_error,
            logging::get_diagnostics,
            logging::get_log_directory,
            logging::open_log_folder,
            // GIF search
            gifs::gif_search,
            gifs::gif_trending,
            // MLS group E2EE
            mls::mls_init_channel,
            mls::mls_create_key_package,
            mls::mls_add_member,
            mls::mls_consume_welcome,
            mls::mls_call_key,
            mls::mls_publish_key_packages,
            mls::mls_sync_channel,
            mls::mls_sync_space,
            mls::mls_sync_all,
            mls::mls_channel_status,
            // In-app Updater
            updater::check_for_updates,
            updater::download_and_install_update,
            // Privacy Tools & Diagnostics
            privacy_tools::check_tor_status,
            privacy_tools::check_ip_leak,
            privacy_tools::check_password_pwned,
            privacy_tools::scan_urlhaus,
            privacy_tools::fetch_link_preview,
            privacy_tools::generate_qr_svg,
            privacy_tools::get_network_asn_info,
            privacy_tools::generate_privacy_avatar,
            privacy_tools::detect_clock_skew,
            privacy_tools::test_proxy_connection,
            privacy_tools::detect_local_tor_services,
            privacy_tools::detect_system_vpn_services,
            privacy_tools::validate_wireguard_profile,
            privacy_tools::probe_local_port,
            privacy_tools::parse_shadowsocks_uri,
            privacy_tools::get_privacy_endpoints_and_relays,
            // Media Scrape
            media_scrape::scrape_url,
            translate::translate_text,
            media_cards::fetch_media_card,
        ])
        .run(tauri::generate_context!())
        .expect("LD Chat: fatal error while running application");
}

/// Initialize tracing: console output plus a rolling daily file log in the
/// app data directory. No PII, keys, tokens or plaintext content is logged.
fn init_logging() {
    let env_filter = tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| "ld_chat=debug,tauri=warn,tokio=warn".into());
    let log_dir = default_log_dir();
    // Rolling daily file appender producing `ld-chat.YYYY-MM-DD.log`; the file
    // layer must be ANSI-free so escape codes never corrupt the log file.
    if std::fs::create_dir_all(&log_dir).is_ok() {
        if let Ok(file_appender) = tracing_appender::rolling::RollingFileAppender::builder()
            .rotation(tracing_appender::rolling::Rotation::DAILY)
            .filename_prefix("ld-chat")
            .filename_suffix("log")
            .build(&log_dir)
        {
            let (file_writer, guard) = tracing_appender::non_blocking(file_appender);
            let file_layer = tracing_subscriber::fmt::layer()
                .with_writer(file_writer)
                .with_target(true)
                .with_ansi(false)
                .compact();
            let console_layer = tracing_subscriber::fmt::layer().with_target(false).compact();
            tracing_subscriber::registry()
                .with(console_layer)
                .with(file_layer)
                .with(env_filter)
                .init();
            // Keep the non-blocking writer alive for the whole process lifetime.
            std::mem::forget(guard);
            info!(
                "LD Chat logging initialized Ã¢â‚¬â€ log file: {}/ld-chat.YYYY-MM-DD.log",
                log_dir.display()
            );
            return;
        }
    }
    tracing_subscriber::fmt()
        .with_env_filter(env_filter)
        .with_target(false)
        .compact()
        .init();
}

pub(crate) fn default_log_dir() -> std::path::PathBuf {
    #[cfg(windows)]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            return std::path::PathBuf::from(appdata)
                .join("com.ldchat.desktop")
                .join("logs");
        }
    }
    if let Ok(home) = std::env::var("HOME") {
        return std::path::PathBuf::from(home)
            .join(".config")
            .join("ld-chat")
            .join("logs");
    }
    std::path::PathBuf::from("logs")
}



