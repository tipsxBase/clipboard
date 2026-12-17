pub mod plugins;
mod commands;
mod crypto;
mod db;
mod file_manager;
mod editor_keys;
mod main_window;
mod models;
mod monitor;
mod ocr;
mod opencode_api;
mod opencode_approval;
mod opencode_chat;
mod opencode_mcp;
mod opencode_sidecar;
mod opencode_tools;
mod popup;
mod rules;
mod screen_recording;
mod screenshot;
mod scroll_controls;
mod state;
mod storage_paths;
mod sync_commands;
mod tray;
mod utils;
mod window_capture;

use clipboard_master::Master;
use std::sync::{Arc, Mutex};
use std::thread;
use tauri::tray::TrayIconBuilder;
use tauri::{Emitter, Manager};
use tauri_plugin_global_shortcut::GlobalShortcutExt;

use crate::commands::*;
use crate::crypto::Crypto;
use crate::db::Database;
use crate::file_manager::FileManager;
use crate::main_window::{dismiss_main_window, is_login_launch, show_main_window, AUTOSTART_ARGS};
use crate::models::{AppConfig, ClipboardItem};
use crate::monitor::ClipboardMonitor;
use crate::popup::{dismiss_clipboard_popup, toggle_popup};
use crate::state::AppState;
use crate::storage_paths::StoragePaths;
use crate::utils::write_to_clipboard;
use tauri_plugin_updater::UpdaterExt;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Initialize unified storage paths
    let storage_paths = StoragePaths::new();
    storage_paths
        .ensure_dirs()
        .expect("Failed to create storage directories");

    let db_path = storage_paths.db_path();
    let key_path = storage_paths.key_path();
    let crypto = Arc::new(Crypto::new(&key_path));
    let db = Arc::new(Database::new(&db_path, crypto).expect("Failed to initialize database"));

    // Load config from database
    let config = AppConfig::from_db(&db);
    let rules_engine = Arc::new(rules::RulesEngine::new(db.clone()));

    let shortcut_key = config.shortcut.clone();
    let screenshot_shortcut_key = config.screenshot_shortcut.clone();
    let config_arc = Arc::new(Mutex::new(config));

    let is_paused = Arc::new(Mutex::new(false));
    let is_paused_state = is_paused.clone();
    let is_recording_shortcut = Arc::new(Mutex::new(false));
    let is_recording_shortcut_state = is_recording_shortcut.clone();
    let is_recording_screenshot_shortcut = Arc::new(Mutex::new(false));
    let is_recording_screenshot_shortcut_state = is_recording_screenshot_shortcut.clone();
    let last_app_change = Arc::new(Mutex::new(None));
    let last_app_change_state = last_app_change.clone();
    let last_app_image_change = Arc::new(Mutex::new(None));
    let last_app_image_change_state = last_app_image_change.clone();
    let last_app_file_change = Arc::new(Mutex::new(None));
    let last_app_file_change_state = last_app_file_change.clone();
    let paste_stack = Arc::new(Mutex::new(Vec::<ClipboardItem>::new()));
    let paste_stack_state = paste_stack.clone();
    let current_captures = Arc::new(Mutex::new(None));
    let current_captures_state = current_captures.clone();
    let launch_in_background = is_login_launch(std::env::args_os().skip(1));
    let mut context = tauri::generate_context!();
    main_window::prepare_main_window_file_drop(context.config_mut());
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    let context = {
        let style = if cfg!(target_os = "macos") {
            tauri::TitleBarStyle::Overlay
        } else {
            tauri::TitleBarStyle::Visible
        };
        main_window::prepare_native_title_bar(context.config_mut(), style);
        context
    };

    tauri::Builder::default()
        .manage(plugins::ui::UiHost::new(storage_paths.root(), db.clone()))
        .register_uri_scheme_protocol("clipoboard", plugins::ui::resource)
        .on_page_load(|view, payload| {
            // A full reload loses all JS session handles, including detached tabs.
            if view.label() == "main"
                && matches!(payload.event(), tauri::webview::PageLoadEvent::Started)
            {
                #[cfg(target_os = "macos")]
                let _ = view.run_on_main_thread(|| editor_keys::route_to_editor(false));
                view.state::<plugins::ui::UiHost>().release(&view.window(), None);
            }
        })
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(AUTOSTART_ARGS.to_vec()),
        ))
        .plugin(tauri_plugin_log::Builder::new().build())
        .setup(move |app| {
            #[cfg(target_os = "macos")]
            {
                app.manage(main_window::PopupReopenGuard::default());
                popup::install_focus_tracking(app.handle());
                app.set_activation_policy(tauri::ActivationPolicy::Regular);
                if let Some(window) = app.get_webview_window("popup") {
                    popup::prepare_popup_window(&window);
                }
            }

            let handle = app.handle().clone();
            let trash_db = db.clone();
            let trash_events = handle.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    let trash_db = trash_db.clone();
                    match tauri::async_runtime::spawn_blocking(move || {
                        trash_db.purge_expired_knowledge_trash(chrono::Utc::now().timestamp())
                    }).await {
                        Ok(Ok(ids)) if !ids.is_empty() => {
                            let _ = trash_events.emit("knowledge-trash-expired", ids);
                        }
                        Ok(Ok(_)) => {}
                        Ok(Err(error)) => log::warn!("Knowledge trash cleanup failed: {error}"),
                        Err(error) => log::warn!("Knowledge trash cleanup task failed: {error}"),
                    }
                    tokio::time::sleep(std::time::Duration::from_secs(60 * 60)).await;
                }
            });

            // 初始化文件管理器（仅管理临时目录）
            let file_manager = Arc::new(
                FileManager::new(storage_paths.temp_screenshot_dir().clone())
                    .expect("Failed to initialize file manager"),
            );

            // 启动时清理过期文件（超过 24 小时）
            let _ = file_manager.cleanup_expired_files(std::time::Duration::from_secs(24 * 3600));

            // 启动时自动检查更新（延迟 10 秒避免阻塞启动）
            // 只通知用户有更新，不自动下载
            let update_check_handle = handle.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_secs(10)).await;
                log::info!("Auto checking for updates on startup...");

                if let Ok(updater) = update_check_handle.updater() {
                    match updater.check().await {
                        Ok(Some(_update)) => {
                            // 只通知用户有更新可用，不自动下载
                            // 用户可以从托盘点击查看详情并手动更新
                            log::info!(
                                "Update available on startup: {} (current: {})",
                                _update.version,
                                update_check_handle.package_info().version
                            );
                            // 保存更新信息到 state
                            let state = update_check_handle.state::<AppState>();
                            if let Ok(mut update_info) = state.update_info.lock() {
                                *update_info = Some(crate::state::UpdateInfo {
                                    version: _update.version.to_string(),
                                    current_version: update_check_handle.package_info().version.to_string(),
                                });
                            }
                            // 更新托盘菜单显示更新提示
                            let _ = crate::tray::update_version_menu_item(&update_check_handle, true);
                            let _ = update_check_handle.emit(
                                "update-detected",
                                serde_json::json!({
                                    "version": _update.version.to_string(),
                                    "current_version": update_check_handle.package_info().version.to_string(),
                                }),
                            );
                        }
                        Ok(None) => {
                            log::info!("App is up to date on startup");
                        }
                        Err(e) => {
                            log::warn!("Startup update check failed: {}", e);
                        }
                    }
                }
            });

            // 定时检查更新（每天一次）
            let scheduled_update_handle = handle.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    // 每 24 小时检查一次
                    tokio::time::sleep(std::time::Duration::from_secs(24 * 60 * 60)).await;
                    log::info!("Scheduled update check...");

                    if let Ok(updater) = scheduled_update_handle.updater() {
                        match updater.check().await {
                            Ok(Some(_update)) => {
                                log::info!(
                                    "Scheduled check found update: {}",
                                    _update.version
                                );
                                // 保存更新信息到 state
                                let state = scheduled_update_handle.state::<AppState>();
                                if let Ok(mut update_info) = state.update_info.lock() {
                                    *update_info = Some(crate::state::UpdateInfo {
                                        version: _update.version.to_string(),
                                        current_version: scheduled_update_handle.package_info().version.to_string(),
                                    });
                                }
                                // 更新托盘菜单显示更新提示
                                let _ = crate::tray::update_version_menu_item(&scheduled_update_handle, true);
                                let _ = scheduled_update_handle.emit(
                                    "update-detected",
                                    serde_json::json!({
                                        "version": _update.version.to_string(),
                                        "current_version": scheduled_update_handle.package_info().version.to_string(),
                                    }),
                                );
                            }
                            Ok(None) => {
                                log::info!("Scheduled check: app is up to date");
                            }
                            Err(e) => {
                                log::warn!("Scheduled update check failed: {}", e);
                            }
                        }
                    }
                }
            });

            // 将状态交给 Tauri 管理
            app.manage(plugins::PluginHost::default());
            app.manage(plugins::workspace::WorkspaceHost::default());
            app.manage(opencode_chat::ChatControl::default());
            app.manage(scroll_controls::PreviewStore::default());
            app.manage(screen_recording::RecordingControl::default());
            app.manage(AppState {
                db: db.clone(),
                config: config_arc.clone(),
                is_paused: is_paused_state.clone(),
                is_recording_shortcut: is_recording_shortcut_state.clone(),
                is_recording_screenshot_shortcut: is_recording_screenshot_shortcut_state.clone(),
                last_app_change: last_app_change_state.clone(),
                last_app_image_change: last_app_image_change_state.clone(),
                last_app_file_change: last_app_file_change_state.clone(),
                paste_stack: paste_stack_state.clone(),
                current_captures: current_captures_state.clone(),
                pending_capture_overlays: Mutex::new(None),
                is_closing_capture: Arc::new(std::sync::atomic::AtomicBool::new(false)),
                screenshot_source_pid: Arc::new(Mutex::new(None)),
                is_capturing: Arc::new(std::sync::atomic::AtomicBool::new(false)),
                scrolling_capture_session: Mutex::new(None),
                screenshot_item: Mutex::new(None),
                pause_item: Arc::new(Mutex::new(None)),
                version_item: Arc::new(Mutex::new(None)),
                file_manager: file_manager.clone(),
                storage_paths: Arc::new(storage_paths),
                rules_engine: rules_engine.clone(),
                update_info: Arc::new(Mutex::new(None)),
            });
            sync_commands::install(app.handle());

            if let Err(error) =
                register_screenshot_shortcut(app.handle(), screenshot_shortcut_key.as_str())
            {
                log::warn!("{}", error);
            }

            // 注册主窗口或弹出窗口快捷键
            if !shortcut_key.is_empty() {
                let shortcut_manager = app.global_shortcut();
                if let Err(e) = shortcut_manager.on_shortcut(
                    shortcut_key.as_str(),
                    move |app, _shortcut, event| {
                        if event.state == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                            // Check if recording shortcut - ignore trigger
                            let state = app.state::<AppState>();
                            if let Ok(is_recording) = state.is_recording_shortcut.lock() {
                                if *is_recording {
                                    log::info!("Main shortcut ignored during recording");
                                    return;
                                }
                            }
                            // Check Paste Stack
                            if let Ok(mut stack) = state.paste_stack.lock() {
                                if !stack.is_empty() {
                                    let item = stack.remove(0);
                                    let _ = write_to_clipboard(app, &item);
                                    return;
                                }
                            }

                            toggle_popup(app);
                        }
                    },
                ) {
                    log::warn!("Failed to register popup shortcut: {}", e);
                }
            }

            // 托盘设置
            let menu = crate::tray::create_tray_menu(app.handle()).unwrap();

            // Store pause item in state
            if let Ok(items) = menu.items() {
                if let Some(item) = items
                    .iter()
                    .find(|i| i.id() == "pause")
                    .and_then(|i| i.as_menuitem())
                {
                    let state = app.state::<AppState>();
                    if let Ok(mut pause_item) = state.pause_item.lock() {
                        *pause_item = Some(item.clone());
                    };
                }
            }

            let tray = TrayIconBuilder::with_id("tray");
            #[cfg(target_os = "macos")]
            let tray = tray
                .icon(tauri::image::Image::from_bytes(include_bytes!(
                    "../icons/macos-menu-bar.png"
                ))?)
                .icon_as_template(true);
            #[cfg(not(target_os = "macos"))]
            let tray = tray.icon(
                app.default_window_icon()
                    .expect("No default window icon found")
                    .clone(),
            );

            let _tray = tray
                .menu(&menu)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "quit" => {
                        app.exit(0);
                    }
                    "show" => show_main_window(app),
                    "screenshot" => request_screenshot(app),
                    "pause" => {
                        let state = app.state::<AppState>();
                        let is_paused = state.is_paused.clone();
                        if let Ok(mut paused) = is_paused.lock() {
                            *paused = !*paused;
                            log::info!("Pause state toggled: {}", *paused);
                            let _ = app.emit("pause-state-changed", *paused);
                            let _ = crate::tray::update_pause_menu_item(app, *paused);
                        };
                    }
                    "clear" => {
                        let _ = clear_history(app.clone(), app.state());
                    }
                    "settings" => {
                        show_main_window(app);
                        if let Some(window) = app.get_window("main") {
                            let _ = window.emit("open-settings", ());
                        }
                    }
                    "check_update" => {
                        // 打开主窗口显示更新对话框
                        show_main_window(app);

                        let handle = app.clone();
                        tauri::async_runtime::spawn(async move {
                            if let Ok(updater) = handle.updater() {
                                log::info!("User requested update check...");
                                match updater.check().await {
                                    Ok(Some(_update)) => {
                                        log::info!(
                                            "Update available: {} (current: {})",
                                            _update.version,
                                            handle.package_info().version
                                        );
                                        // 只通知前端，不自动下载，让用户选择
                                        let _ = handle.emit(
                                            "update-available",
                                            serde_json::json!({
                                                "version": _update.version.to_string(),
                                                "current_version": handle.package_info().version.to_string(),
                                            }),
                                        );
                                    }
                                    Ok(None) => {
                                        log::info!("No update available");
                                        let _ = handle.emit(
                                            "update-not-available",
                                            handle.package_info().version.to_string(),
                                        );
                                    }
                                    Err(e) => {
                                        log::error!("Failed to check for updates: {}", e);
                                        let _ = handle.emit("update-error", e.to_string());
                                    }
                                }
                            } else {
                                log::error!("Failed to get updater");
                            }
                        });
                    }
                    _ => {}
                })
                .build(app)?;

            // 剪切板监听线程
            let monitor_handle = handle.clone();
            thread::spawn(move || {
                // Delay starting the monitor to avoid race conditions with startup tray menu
                std::thread::sleep(std::time::Duration::from_secs(1));

                let monitor = ClipboardMonitor::new(monitor_handle);
                match Master::new(monitor) {
                    Ok(mut master) => {
                        if let Err(e) = master.run() {
                            log::error!("Failed to run clipboard listener: {}", e);
                        }
                    }
                    Err(e) => {
                        log::error!("Failed to create clipboard master: {}", e);
                    }
                }
            });

            if !launch_in_background {
                show_main_window(app.handle());
                #[cfg(target_os = "macos")]
                prepare_capture_overlays(app.handle());
            }
            Ok(())
        })
        .invoke_handler(plugins::ui::guard(tauri::generate_handler![
            sync_commands::sync_action,
            sync_commands::received_chats,
            sync_commands::markdown_transfer,
            get_history,
            plugins::local::local_plugins,
            plugins::standalone::plugin_view_event,
            plugins::standalone::records::plugin_view_collection,
            plugins::market::plugin_market,
            plugins::market::download_text_plugin,
            plugins::ui::view_package::download_plugin_view,
            plugins::ui::view_package::import_plugin_package,
            plugins::ui::view_package::import_plugin_view,
            plugins::ui::view_package::editor_release,
            plugins::ui::view_package::rollback_plugin_view,
            plugins::plugin_status,
            plugins::ui::plugin_contributions,
            plugins::ui::collection_request,
            plugins::ui::collection_select,
            plugins::ui::private_storage,
            plugins::ui::drawing::drawing_list,
            plugins::ui::drawing::drawing_open,
            plugins::ui::drawing::drawing_seed,
            plugins::ui::drawing::drawing_render,
            plugins::ui::drawing::drawing_finish,
            plugins::ui::board_open,
            plugins::ui::board_layout,
            plugins::ui::board_flush,
            plugins::ui::board_close,
            plugins::workspace::workspace_preview,
            plugins::workspace::workspace_confirm,
            plugins::workspace::workspace_cancel,
            plugins::plugin_change,
            plugins::plugin_preview,
            plugins::plugin_cancel,
            plugins::plugin_confirm,
            set_clipboard_item,
            dismiss_clipboard_popup,
            add_to_history,
            create_clipboard_snippet,
            delete_item,
            main_window::main_window_controls_center,
            editor_keys::markdown_editor_focus,
            toggle_sensitive,
            toggle_pin,
            toggle_snippet,
            update_clipboard_item_content,
            clear_history,
            get_config,
            save_config,
            set_paused,
            get_paused,
            get_item_content,
            get_item_by_id,
            get_history_count,
            create_collection,
            get_collections,
            delete_collection,
            update_collection,
            set_item_collection,
            create_knowledge_group,
            get_knowledge_groups,
            update_knowledge_group,
            delete_knowledge_group,
            create_knowledge_item,
            list_knowledge_items,
            list_knowledge_entries,
            list_knowledge_groups_page,
            list_knowledge_entries_page,
            search_knowledge_sidebar,
            list_knowledge_tags,
            list_knowledge_trash,
            clear_knowledge_trash,
            get_knowledge_item,
            update_knowledge_item,
            rename_knowledge_item,
            set_knowledge_item_trashed,
            delete_knowledge_item,
            search_knowledge,
            get_knowledge_backlinks,
            prepare_knowledge_seed_from_history,
            set_paste_stack,
            ocr_image,
            run_knowledge_ai,
            start_capture,
            close_capture,
            get_capture_data,
            screen_recording::screen_recording_available,
            screen_recording::prepare_screen_recording,
            screen_recording::cancel_screen_recording_preparation,
            screen_recording::start_screen_recording,
            screen_recording::get_screen_recording_status,
            screen_recording::stop_screen_recording,
            screen_recording::set_screen_recording_paused,
            screen_recording::save_screen_recording,
            screen_recording::copy_screen_recording,
            screen_recording::dismiss_screen_recording,
            read_capture_frame,
            capture_overlay_ready,
            capture_overlay_painted,
            capture_scrolling_screenshot,
            finish_scrolling_capture,
            get_scrolling_capture_preview,
            get_scrolling_capture_ui,
            save_captured_image,
            save_captured_image_as,
            cleanup_temp_files,
            cleanup_expired_temp_files,
            get_temp_file_count,
            get_temp_directory,
            check_screen_recording_permission,
            get_rules,
            add_rule,
            update_rule,
            delete_rule,
            download_and_install_update,
            set_recording_shortcut,
            set_recording_screenshot_shortcut,
            restart_app,
            get_app_version,
            stream_agent_chat,
            cancel_agent_chat,
            opencode_chat::reply_knowledge_chat_write,
            opencode_chat::generate_knowledge_summary,
            upload_editor_image,
            opencode_chat::list_chat_sessions,
            opencode_chat::get_active_chat_turn,
            opencode_chat::get_chat_inbox,
            opencode_chat::get_chat_questions,
            opencode_chat::reply_chat_question,
            opencode_chat::fork_chat_session,
            opencode_chat::stage_chat_revert,
            opencode_chat::clear_chat_revert,
            opencode_chat::archive_chat_session,
            opencode_chat::pin_chat_session,
            opencode_chat::enqueue_chat_input,
            opencode_chat::cancel_chat_input,
            opencode_chat::get_chat_messages,
            opencode_chat::get_chat_models,
            opencode_chat::delete_chat_session,
            opencode_chat::rename_chat_session,
            opencode_chat::copy_chat_text,
        ]))
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::CloseRequested { api, .. } => {
                match window.label() {
                    "main" => {
                        api.prevent_close();
                        window.state::<plugins::PluginHost>().cancel(None);
                        window.state::<plugins::workspace::WorkspaceHost>().cancel(None);
                        dismiss_main_window(window);
                    }
                    "popup" => {
                        api.prevent_close();
                        if let Some(popup) = window.get_webview_window("popup") {
                            let _ = dismiss_clipboard_popup(popup);
                        }
                    }
                    _ => {}
                }
            }
            tauri::WindowEvent::Focused(focused) => {
                #[cfg(target_os = "macos")]
                if !focused && window.label() == "main" {
                    editor_keys::route_to_editor(false);
                }
                if *focused && window.label() == "main" {
                    sync_commands::foreground(window.app_handle());
                }
                if matches!(window.label(), "main" | "popup") {
                    log::debug!(target: "clipo_window", "{} focus: {focused}", window.label());
                }
                if !focused && window.label() == "popup" {
                    popup::popup_lost_focus(window);
                }
                #[cfg(target_os = "macos")]
                if *focused && window.label() == "main" {
                    let app = window.app_handle().clone();
                    let callback_app = app.clone();
                    let _ = app.run_on_main_thread(move || {
                        if callback_app
                            .get_window("main")
                            .is_some_and(|window| window.is_focused().unwrap_or(false))
                        {
                            prepare_capture_overlays(&callback_app);
                        }
                    });
                }
            }
            _ => {}
        })
        .build(context)
        .expect("error while building tauri application")
        .run(|_app, _event| {
            if matches!(_event, tauri::RunEvent::Exit) {
                _app.state::<opencode_chat::ChatControl>().shutdown();
            }
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen {
                has_visible_windows,
                ..
            } = _event
            {
                let popup_visible = _app
                    .get_webview_window("popup")
                    .is_some_and(|window| window.is_visible().unwrap_or(false));
                let would_reopen =
                    main_window::should_reopen_main_window(has_visible_windows, popup_visible);
                let suppressed = would_reopen
                    && _app
                        .state::<main_window::PopupReopenGuard>()
                        .consume_recent_dismissal(std::time::Instant::now());
                log::debug!(
                    target: "clipo_window",
                    "macOS reopen: visible_windows={has_visible_windows}, popup_visible={popup_visible}, suppressed={suppressed}"
                );
                if would_reopen && !suppressed {
                    show_main_window(_app);
                }
            }
        });
}
