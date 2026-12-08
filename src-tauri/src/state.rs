use crate::db::Database;
use crate::file_manager::FileManager;
use crate::models::{AppConfig, CaptureResult, ClipboardItem};
use crate::rules::RulesEngine;
use crate::storage_paths::StoragePaths;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use tauri::menu::MenuItem;
use tauri::Wry;

pub(crate) struct CaptureOverlayReadiness {
    pub(crate) layout_ready: bool,
    waiting: HashSet<u32>,
    retries: HashMap<u32, String>,
    done: tokio::sync::oneshot::Sender<()>,
}

impl CaptureOverlayReadiness {
    pub(crate) fn is_waiting(&self, screen_id: u32) -> bool {
        self.waiting.contains(&screen_id)
    }

    pub(crate) fn expect_retry(&mut self, screen_id: u32, retry: String) -> bool {
        if !self.is_waiting(screen_id) {
            return false;
        }
        self.retries.insert(screen_id, retry);
        true
    }

    pub(crate) fn new(
        captures: &[CaptureResult],
    ) -> (Self, tokio::sync::oneshot::Receiver<()>) {
        let (done, receiver) = tokio::sync::oneshot::channel();
        (
            Self {
                layout_ready: false,
                waiting: captures.iter().map(|capture| capture.id).collect(),
                retries: HashMap::new(),
                done,
            },
            receiver,
        )
    }

    pub(crate) fn mark_ready(pending: &mut Option<Self>, screen_id: u32, retry: Option<&str>) {
        let all_ready = pending
            .as_mut()
            .is_some_and(|capture| {
                capture.retries.get(&screen_id).is_none_or(|expected| Some(expected.as_str()) == retry)
                    && capture.waiting.remove(&screen_id)
                    && capture.waiting.is_empty()
            });
        if all_ready {
            if let Some(capture) = pending.take() {
                let _ = capture.done.send(());
            }
        }
    }
}

/// Update info structure for tracking available updates
#[derive(Clone, serde::Serialize)]
pub struct UpdateInfo {
    pub version: String,
    pub current_version: String,
}

pub struct AppState {
    pub db: Arc<Database>,
    pub config: Arc<Mutex<AppConfig>>,
    pub is_paused: Arc<Mutex<bool>>,
    pub is_recording_shortcut: Arc<Mutex<bool>>,
    pub is_recording_screenshot_shortcut: Arc<Mutex<bool>>,
    pub last_app_change: Arc<Mutex<Option<String>>>,
    pub last_app_image_change: Arc<Mutex<Option<Vec<u8>>>>,
    pub last_app_file_change: Arc<Mutex<Option<Vec<String>>>>,
    pub paste_stack: Arc<Mutex<Vec<ClipboardItem>>>,
    pub current_captures: Arc<Mutex<Option<Vec<CaptureResult>>>>,
    pub(crate) pending_capture_overlays: Mutex<Option<CaptureOverlayReadiness>>,
    /// Process that was frontmost before screenshot overlays were created.
    pub screenshot_source_pid: Arc<Mutex<Option<u64>>>,
    /// Prevents overlapping requests until the capture overlays are ready.
    pub is_capturing: Arc<AtomicBool>,
    pub(crate) is_closing_capture: Arc<AtomicBool>,
    pub scrolling_capture_session: Mutex<Option<Arc<crate::scroll_controls::CaptureSession>>>,
    pub screenshot_item: Mutex<Option<MenuItem<Wry>>>,
    pub pause_item: Arc<Mutex<Option<MenuItem<Wry>>>>,
    pub version_item: Arc<Mutex<Option<MenuItem<Wry>>>>,
    pub file_manager: Arc<FileManager>,
    pub storage_paths: Arc<StoragePaths>,
    pub rules_engine: Arc<RulesEngine>,
    pub update_info: Arc<Mutex<Option<UpdateInfo>>>,
}
