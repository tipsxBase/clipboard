#[cfg(target_os = "macos")]
mod macos_panels;
#[cfg(target_os = "windows")]
mod windows_mask;
#[cfg(target_os = "macos")]
pub use macos_panels::GuidedControls;

use crate::models::{CaptureResult, CaptureSelection};
#[cfg(not(target_os = "macos"))]
use base64::{engine::general_purpose, Engine as _};
use image::{
    codecs::png::{CompressionType, FilterType, PngEncoder},
    ImageEncoder, RgbaImage,
};
#[cfg(not(target_os = "macos"))]
use std::sync::Arc;
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};
#[cfg(not(target_os = "macos"))]
use tauri::{Emitter, Manager};

pub const WINDOW_LABEL: &str = "screenshot-scroll-controls";
#[cfg(not(target_os = "macos"))]
const PREVIEW_EVENT: &str = "scrolling-capture-preview";
pub const ACTION_LABEL: &str = "screenshot-scroll-actions";
#[cfg(not(target_os = "macos"))]
pub const EDGE_PREFIX: &str = "screenshot-scroll-edge-";
#[cfg(not(target_os = "macos"))]
const STAGE_EVENT: &str = "scrolling-capture-stage";

#[derive(serde::Deserialize)]
pub struct ScrollControlLabels {
    pub hint: String,
    pub stop: String,
    pub resume: String,
    pub confirm: String,
    pub cancel: String,
    pub paused: String,
    pub bottom: String,
    pub partial: String,
}

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CaptureAction {
    Stop,
    Resume,
    Confirm,
    Cancel,
}

#[derive(Clone, Copy, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CaptureStage {
    #[default]
    Scrolling,
    Paused,
    Bottom,
    Partial,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum CaptureRequest {
    #[default]
    Scroll,
    Pause,
    Confirm,
    Cancel,
}

#[derive(Default)]
struct CaptureStatus {
    stage: CaptureStage,
    request: CaptureRequest,
}

#[derive(Default)]
pub struct CaptureSession {
    pub separate_actions: bool,
    pub actions_above: bool,
    status: Mutex<CaptureStatus>,
    changed: Condvar,
}

impl CaptureSession {
    pub fn new(separate_actions: bool, actions_above: bool) -> Self {
        Self {
            separate_actions,
            actions_above,
            ..Self::default()
        }
    }

    pub fn is_cancelled(&self) -> bool {
        self.request() == CaptureRequest::Cancel
    }

    pub fn act(&self, action: CaptureAction) -> bool {
        use CaptureRequest as Request;
        let Ok(mut status) = self.status.lock() else {
            return false;
        };
        if matches!(status.request, Request::Confirm | Request::Cancel) {
            return false;
        }
        status.request = match action {
            CaptureAction::Stop => Request::Pause,
            CaptureAction::Resume if status.stage == CaptureStage::Paused => Request::Scroll,
            CaptureAction::Resume => return false,
            CaptureAction::Confirm => Request::Confirm,
            CaptureAction::Cancel => Request::Cancel,
        };
        self.changed.notify_one();
        true
    }

    pub fn request(&self) -> CaptureRequest {
        self.status
            .lock()
            .map_or(CaptureRequest::Cancel, |status| status.request)
    }

    pub fn stage(&self) -> CaptureStage {
        self.status
            .lock()
            .map_or(CaptureStage::Partial, |status| status.stage)
    }

    pub fn set_stage(&self, stage: CaptureStage) -> bool {
        let Ok(mut status) = self.status.lock() else {
            return false;
        };
        let changed = status.stage != stage;
        status.stage = stage;
        changed
    }

    pub fn wait_for_scroll_or_finish(&self) {
        if let Ok(status) = self.status.lock() {
            drop(
                self.changed
                    .wait_while(status, |status| match status.request {
                        CaptureRequest::Pause => true,
                        CaptureRequest::Scroll => {
                            matches!(status.stage, CaptureStage::Bottom | CaptureStage::Partial)
                        }
                        CaptureRequest::Confirm | CaptureRequest::Cancel => false,
                    }),
            );
        }
    }
}

pub fn publish_stage(app: &tauri::AppHandle, stage: CaptureStage) {
    #[cfg(target_os = "macos")]
    macos_panels::update_stage(app, stage);
    #[cfg(not(target_os = "macos"))]
    for label in [ACTION_LABEL, WINDOW_LABEL] {
        let _ = app.emit_to(
            tauri::EventTarget::webview_window(label),
            STAGE_EVENT,
            stage,
        );
    }
}

#[derive(Clone, serde::Serialize)]
pub struct PreviewFrame {
    image: String,
    height: u32,
}

#[derive(Default)]
pub struct PreviewStore(Mutex<Option<PreviewFrame>>);

impl PreviewStore {
    pub fn latest(&self) -> Option<PreviewFrame> {
        self.0.lock().ok()?.clone()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Bounds {
    pub(crate) left: i32,
    pub(crate) top: i32,
    pub(crate) right: i32,
    pub(crate) bottom: i32,
}

impl Bounds {
    pub fn contains(self, (x, y): (f64, f64)) -> bool {
        x >= f64::from(self.left)
            && x < f64::from(self.right)
            && y >= f64::from(self.top)
            && y < f64::from(self.bottom)
    }

    pub(crate) fn for_display(capture: &CaptureResult) -> Self {
        Self {
            left: capture.x,
            top: capture.y,
            right: capture.x + capture.desktop_width as i32,
            bottom: capture.y + capture.desktop_height as i32,
        }
    }

    pub(crate) fn fit(
        self,
        width: i32,
        height: i32,
        desired: (i32, i32),
        gap: i32,
    ) -> Option<Self> {
        let min_x = self.left + gap;
        let min_y = self.top + gap;
        let max_x = self.right - width - gap;
        let max_y = self.bottom - height - gap;
        if min_x > max_x || min_y > max_y {
            return None;
        }
        let left = desired.0.clamp(min_x, max_x);
        let top = desired.1.clamp(min_y, max_y);
        Some(Self {
            left,
            top,
            right: left + width,
            bottom: top + height,
        })
    }
}

#[derive(Default)]
pub struct WorkAreas {
    bounds: Vec<((i32, i32), Bounds)>,
    #[cfg(target_os = "macos")]
    top_safe_insets: Vec<(u32, u32)>,
}

impl WorkAreas {
    pub(crate) fn for_display(&self, display: &CaptureResult) -> Bounds {
        self.bounds
            .iter()
            .find(|(origin, _)| *origin == (display.x, display.y))
            .map(|(_, bounds)| *bounds)
            .unwrap_or_else(|| Bounds::for_display(display))
    }

    #[cfg(target_os = "macos")]
    pub fn top_safe_inset(&self, display_id: u32) -> u32 {
        self.top_safe_insets
            .iter()
            .find(|(id, _)| *id == display_id)
            .map_or(0, |(_, inset)| *inset)
    }
}

pub async fn monitor_work_areas(app: &tauri::AppHandle) -> WorkAreas {
    #[cfg(target_os = "macos")]
    {
        let (send, receive) = tokio::sync::oneshot::channel();
        if app
            .run_on_main_thread(move || {
                use objc2::{runtime::NSObjectProtocol, sel, MainThreadMarker};
                use objc2_app_kit::NSScreen;
                use objc2_foundation::{NSNumber, NSString};
                let mut areas = WorkAreas::default();
                if let Some(main_thread) = MainThreadMarker::new() {
                    let screens = NSScreen::screens(main_thread);
                    let display_id_key = NSString::from_str("NSScreenNumber");
                    if let Some(primary) = screens.firstObject() {
                        let primary = primary.frame();
                        let desktop_top = primary.origin.y + primary.size.height;
                        for screen in screens.iter() {
                            let frame = screen.frame();
                            let visible = screen.visibleFrame();
                            let origin = (
                                frame.origin.x.round() as i32,
                                (desktop_top - frame.origin.y - frame.size.height).round() as i32,
                            );
                            // The safe-area selector was added in macOS 12.
                            if screen.respondsToSelector(sel!(safeAreaInsets)) {
                                if let Some(number) =
                                    screen.deviceDescription().objectForKey(&display_id_key)
                                {
                                    if let Some(id) = number.downcast_ref::<NSNumber>() {
                                        let top =
                                            screen.safeAreaInsets().top.ceil().max(0.0) as u32;
                                        areas.top_safe_insets.push((id.unsignedIntValue(), top));
                                    }
                                }
                            }
                            areas.bounds.push((
                                origin,
                                Bounds {
                                    left: visible.origin.x.ceil() as i32,
                                    top: (desktop_top - visible.origin.y - visible.size.height)
                                        .ceil() as i32,
                                    right: (visible.origin.x + visible.size.width).floor() as i32,
                                    bottom: (desktop_top - visible.origin.y).floor() as i32,
                                },
                            ));
                        }
                    }
                }
                let _ = send.send(areas);
            })
            .is_ok()
        {
            return receive.await.unwrap_or_default();
        }
        WorkAreas::default()
    }
    #[cfg(not(target_os = "macos"))]
    {
        WorkAreas {
            bounds: app
                .available_monitors()
                .unwrap_or_default()
                .into_iter()
                .map(|monitor| {
                    let position = monitor.position();
                    let area = monitor.work_area();
                    (
                        (position.x, position.y),
                        Bounds {
                            left: area.position.x,
                            top: area.position.y,
                            right: area.position.x + area.size.width as i32,
                            bottom: area.position.y + area.size.height as i32,
                        },
                    )
                })
                .collect(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Placement {
    bounds: Bounds,
    preview: bool,
}

fn beside_selection(
    screen: Bounds,
    selection: Bounds,
    scale: f64,
    reserved: Option<Bounds>,
) -> Option<Placement> {
    let gap = (8.0 * scale).round() as i32;
    let center_x = (selection.left + selection.right) / 2;
    let center_y = (selection.top + selection.bottom) / 2;
    let spaces = [
        Bounds {
            left: selection.right,
            ..screen
        },
        Bounds {
            right: selection.left,
            ..screen
        },
        Bounds {
            top: selection.bottom,
            ..screen
        },
        Bounds {
            bottom: selection.top,
            ..screen
        },
    ];
    for (sizes, preview) in [
        (&[(256.0, 360.0), (200.0, 240.0), (136.0, 176.0)][..], true),
        (&[(256.0, 48.0), (128.0, 48.0)][..], false),
    ] {
        for space in spaces {
            for &(width, height) in sizes {
                let width = (width * scale).round() as i32;
                let height = (height * scale).round() as i32;
                let centered = (center_x - width / 2, center_y - height / 2);
                if let Some(bounds) = space
                    .fit(width, height, centered, gap)
                    .filter(|bounds| reserved.is_none_or(|reserved| !intersects(*bounds, reserved)))
                {
                    return Some(Placement { bounds, preview });
                }
            }
        }
    }

    None
}

pub fn selection_bounds(display: &CaptureResult, selection: &CaptureSelection) -> Bounds {
    let screen = Bounds::for_display(display);
    Bounds {
        left: screen.left + selection.x.round() as i32,
        right: screen.left + (selection.x + selection.w).round() as i32,
        top: screen.top + selection.y.round() as i32,
        bottom: screen.top + (selection.y + selection.h).round() as i32,
    }
}

fn intersects(a: Bounds, b: Bounds) -> bool {
    a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
}

fn action_bounds(screen: Bounds, crop: Bounds, scale: f64) -> Option<Bounds> {
    let gap = (2.0 * scale).round() as i32;
    let width = (216.0 * scale).round() as i32;
    let height = (72.0 * scale).round() as i32;
    let left = crop.right - width;
    [crop.bottom + gap, crop.top - height - gap]
        .into_iter()
        .filter(|&top| top >= screen.top && top + height <= screen.bottom)
        .find_map(|top| screen.fit(width, height, (left, top), 0))
}

fn selection_edges(screen: Bounds, crop: Bounds, thickness: i32) -> Vec<Bounds> {
    [
        Bounds {
            top: crop.top - thickness,
            bottom: crop.top,
            ..crop
        },
        Bounds {
            top: crop.bottom,
            bottom: crop.bottom + thickness,
            ..crop
        },
        Bounds {
            left: crop.left - thickness,
            right: crop.left,
            ..crop
        },
        Bounds {
            left: crop.right,
            right: crop.right + thickness,
            ..crop
        },
    ]
    .into_iter()
    .filter(|edge| {
        edge.left >= screen.left
            && edge.top >= screen.top
            && edge.right <= screen.right
            && edge.bottom <= screen.bottom
    })
    .collect()
}

fn mask_around_selection(screen: Bounds, crop: Bounds) -> Vec<Bounds> {
    let crop = Bounds {
        left: crop.left.clamp(screen.left, screen.right),
        top: crop.top.clamp(screen.top, screen.bottom),
        right: crop.right.clamp(screen.left, screen.right),
        bottom: crop.bottom.clamp(screen.top, screen.bottom),
    };
    [
        Bounds {
            bottom: crop.top,
            ..screen
        },
        Bounds {
            top: crop.bottom,
            ..screen
        },
        Bounds {
            right: crop.left,
            top: crop.top,
            bottom: crop.bottom,
            ..screen
        },
        Bounds {
            left: crop.right,
            top: crop.top,
            bottom: crop.bottom,
            ..screen
        },
    ]
    .into_iter()
    .filter(|region| region.right > region.left && region.bottom > region.top)
    .collect()
}

#[cfg(target_os = "macos")]
pub(crate) use macos_panels::SelectionDecorations;

#[cfg(target_os = "windows")]
pub(crate) struct SelectionDecorations {
    mask: windows_mask::ScreenMask,
    edges: Vec<ScrollControls>,
}

#[cfg(target_os = "windows")]
impl SelectionDecorations {
    async fn prepare(
        app: &tauri::AppHandle,
        mask: Vec<Bounds>,
        edges: Vec<Bounds>,
    ) -> tauri::Result<Self> {
        let mask = windows_mask::ScreenMask::prepare(app, mask).await?;
        let edges = edges
            .into_iter()
            .enumerate()
            .map(|(index, bounds)| {
                ScrollControls::prepare_at(
                    app,
                    &format!("screenshot-recording-edge-{index}"),
                    Placement {
                        bounds,
                        preview: false,
                    },
                    true,
                )
            })
            .collect::<tauri::Result<_>>()?;
        Ok(Self { mask, edges })
    }

    pub(crate) async fn show(&self) -> tauri::Result<()> {
        self.mask.reveal().await?;
        for edge in &self.edges {
            edge.window.show()?;
        }
        Ok(())
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub(crate) struct SelectionDecorations;

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
impl SelectionDecorations {
    pub(crate) async fn show(&self) -> tauri::Result<()> {
        Ok(())
    }
}

pub(crate) async fn prepare_recording_selection(
    app: &tauri::AppHandle,
    screen: Bounds,
    mask_area: Bounds,
    crop: Bounds,
    thickness: i32,
) -> tauri::Result<SelectionDecorations> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        let mask = mask_around_selection(mask_area, crop);
        let edges = selection_edges(screen, crop, thickness);
        SelectionDecorations::prepare(app, mask, edges).await
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (app, screen, mask_area, crop, thickness);
        Ok(SelectionDecorations)
    }
}

pub struct GuidedLayout {
    actions: Option<Bounds>,
    actions_above: bool,
    preview: Placement,
    edges: Vec<Bounds>,
    mask: Vec<Bounds>,
    screen: Bounds,
}

pub fn guided_layout(
    captures: &[CaptureResult],
    display: &CaptureResult,
    selection: CaptureSelection,
    work_areas: &WorkAreas,
) -> Option<GuidedLayout> {
    let screen = Bounds::for_display(display);
    let crop = selection_bounds(display, &selection);
    let scale = if cfg!(target_os = "windows") {
        display.scale_factor
    } else {
        1.0
    };
    let work_area = work_areas.for_display(display);
    let actions = action_bounds(work_area, crop, scale);
    let mask_area = if cfg!(target_os = "macos") {
        work_area
    } else {
        screen
    };
    let preview = place_controls(captures, display, crop, actions, work_areas)
        .filter(|placement| placement.preview)?;
    Some(GuidedLayout {
        actions,
        actions_above: actions.is_some_and(|bounds| bounds.bottom <= crop.top),
        preview,
        edges: selection_edges(screen, crop, (2.0 * scale).round() as i32),
        mask: mask_around_selection(mask_area, crop),
        screen,
    })
}

#[cfg(not(target_os = "macos"))]
pub struct GuidedControls {
    _actions: Option<ScrollControls>,
    preview: ScrollControls,
    _edges: Vec<ScrollControls>,
    #[cfg(target_os = "windows")]
    _mask: windows_mask::ScreenMask,
}

impl GuidedLayout {
    pub fn wheel_region(&self) -> crate::window_capture::ScrollWheelRegion {
        crate::window_capture::ScrollWheelRegion {
            screen: self.screen,
            controls: [self.actions, Some(self.preview.bounds)],
        }
    }

    pub fn has_separate_actions(&self) -> bool {
        self.actions.is_some()
    }

    pub fn actions_above(&self) -> bool {
        self.actions_above
    }
}

#[cfg(not(target_os = "macos"))]
impl GuidedControls {
    pub async fn show(
        app: &tauri::AppHandle,
        layout: GuidedLayout,
        session: &Arc<CaptureSession>,
        _labels: ScrollControlLabels,
    ) -> tauri::Result<Self> {
        #[cfg(target_os = "windows")]
        let mask = windows_mask::ScreenMask::show(app, layout.mask).await?;
        let actions = layout
            .actions
            .map(|bounds| {
                ScrollControls::show_at(
                    app,
                    ACTION_LABEL,
                    Placement {
                        bounds,
                        preview: false,
                    },
                    false,
                )
            })
            .transpose()?;
        let preview = ScrollControls::show(app, layout.preview)?;
        let edges = layout
            .edges
            .into_iter()
            .enumerate()
            .map(|(index, bounds)| {
                ScrollControls::show_at(
                    app,
                    &format!("{EDGE_PREFIX}{index}"),
                    Placement {
                        bounds,
                        preview: false,
                    },
                    true,
                )
            })
            .collect::<tauri::Result<Vec<_>>>()?;
        for controls in actions.iter().chain(std::iter::once(&preview)) {
            let session = Arc::downgrade(session);
            controls.window.on_window_event(move |event| {
                if matches!(event, tauri::WindowEvent::Destroyed) {
                    if let Some(session) = session.upgrade() {
                        session.act(CaptureAction::Cancel);
                    }
                }
            });
        }
        Ok(Self {
            _actions: actions,
            preview,
            _edges: edges,
            #[cfg(target_os = "windows")]
            _mask: mask,
        })
    }

    pub fn preview_publisher(&self) -> Option<PreviewPublisher> {
        self.preview.preview_publisher()
    }
}

fn place_controls(
    captures: &[CaptureResult],
    display: &CaptureResult,
    global: Bounds,
    reserved: Option<Bounds>,
    work_areas: &WorkAreas,
) -> Option<Placement> {
    let screen = work_areas.for_display(display);
    // Windows captures use physical desktop pixels. AppKit positions windows in points.
    let scale = if cfg!(target_os = "windows") {
        display.scale_factor
    } else {
        1.0
    };
    let local = beside_selection(screen, global, scale, reserved);
    local
        .filter(|placement| placement.preview)
        .or_else(|| {
            captures
                .iter()
                .filter(|capture| capture.id != display.id)
                .find_map(|capture| {
                    let screen = work_areas.for_display(capture);
                    if screen.left < global.right
                        && screen.right > global.left
                        && screen.top < global.bottom
                        && screen.bottom > global.top
                    {
                        return None;
                    }
                    let scale = if cfg!(target_os = "windows") {
                        capture.scale_factor
                    } else {
                        1.0
                    };
                    let width = (256.0 * scale).round() as i32;
                    let height = (360.0 * scale).round() as i32;
                    let gap = (16.0 * scale).round() as i32;
                    screen
                        .fit(
                            width,
                            height,
                            (
                                (screen.left + screen.right - width) / 2,
                                screen.top + 2 * gap,
                            ),
                            gap,
                        )
                        .map(|bounds| Placement {
                            bounds,
                            preview: true,
                        })
                })
        })
        .or(local)
}

#[cfg(not(target_os = "macos"))]
pub struct ScrollControls {
    window: tauri::WebviewWindow,
    preview: bool,
}

#[cfg(not(target_os = "macos"))]
impl ScrollControls {
    pub fn show(app: &tauri::AppHandle, placement: Placement) -> tauri::Result<Self> {
        Self::show_at(app, WINDOW_LABEL, placement, false)
    }

    fn show_at(
        app: &tauri::AppHandle,
        label: &str,
        placement: Placement,
        edge: bool,
    ) -> tauri::Result<Self> {
        let controls = Self::prepare_at(app, label, placement, edge)?;
        controls.window.show()?;
        Ok(controls)
    }

    fn prepare_at(
        app: &tauri::AppHandle,
        label: &str,
        placement: Placement,
        edge: bool,
    ) -> tauri::Result<Self> {
        let bounds = placement.bounds;
        let mut builder = tauri::WebviewWindowBuilder::new(
            app,
            label,
            tauri::WebviewUrl::App("index.html".into()),
        )
        .title("Scrolling capture")
        .decorations(false)
        .shadow(false)
        .resizable(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .focusable(false)
        .focused(false)
        .accept_first_mouse(true)
        .visible(false);
        if edge {
            builder = builder.background_color(tauri::window::Color(59, 130, 246, 255));
        }
        let window = builder.build()?;
        let controls = Self {
            window,
            preview: placement.preview,
        };
        if edge {
            controls.window.set_ignore_cursor_events(true)?;
        }
        let width = (bounds.right - bounds.left) as u32;
        let height = (bounds.bottom - bounds.top) as u32;
        #[cfg(target_os = "windows")]
        {
            controls
                .window
                .set_position(tauri::PhysicalPosition::new(bounds.left, bounds.top))?;
            controls
                .window
                .set_size(tauri::PhysicalSize::new(width, height))?;
        }
        #[cfg(not(target_os = "windows"))]
        {
            controls
                .window
                .set_position(tauri::LogicalPosition::new(bounds.left, bounds.top))?;
            controls
                .window
                .set_size(tauri::LogicalSize::new(width, height))?;
        }
        Ok(controls)
    }

    pub fn preview_publisher(&self) -> Option<PreviewPublisher> {
        self.preview.then(|| PreviewPublisher {
            surface: PreviewSurface::Webview(self.window.clone()),
            last_sent: None,
        })
    }
}

#[cfg(not(target_os = "macos"))]
impl Drop for ScrollControls {
    fn drop(&mut self) {
        if self.window.label() == WINDOW_LABEL {
            if let Ok(mut preview) = self.window.state::<PreviewStore>().0.lock() {
                *preview = None;
            }
        }
        let _ = self.window.destroy();
    }
}

enum PreviewSurface {
    #[cfg(not(target_os = "macos"))]
    Webview(tauri::WebviewWindow),
    #[cfg(target_os = "macos")]
    NativePanel(tauri::AppHandle),
}

pub struct PreviewPublisher {
    surface: PreviewSurface,
    last_sent: Option<(Instant, u32)>,
}

impl PreviewPublisher {
    #[cfg(target_os = "macos")]
    fn for_native_panel(app: tauri::AppHandle) -> Self {
        Self {
            surface: PreviewSurface::NativePanel(app),
            last_sent: None,
        }
    }

    pub fn publish_final(&mut self, chunks: &[RgbaImage], height: u32) {
        self.last_sent = None;
        self.publish(chunks, height);
    }

    pub fn publish(&mut self, chunks: &[RgbaImage], height: u32) {
        let now = Instant::now();
        if self.last_sent.is_some_and(|(last, last_height)| {
            last_height == height || now.duration_since(last) < Duration::from_millis(250)
        }) {
            return;
        }
        self.last_sent = Some((now, height));
        let thumbnail = stitched_thumbnail(chunks, height);
        let mut png = Vec::new();
        let encoder =
            PngEncoder::new_with_quality(&mut png, CompressionType::Fast, FilterType::Sub);
        if encoder
            .write_image(
                thumbnail.as_raw(),
                thumbnail.width(),
                thumbnail.height(),
                image::ExtendedColorType::Rgba8,
            )
            .is_err()
        {
            return;
        }
        match &self.surface {
            #[cfg(target_os = "macos")]
            PreviewSurface::NativePanel(app) => macos_panels::publish(app, png),
            #[cfg(not(target_os = "macos"))]
            PreviewSurface::Webview(window) => {
                let frame = PreviewFrame {
                    image: format!(
                        "data:image/png;base64,{}",
                        general_purpose::STANDARD.encode(png)
                    ),
                    height,
                };
                if let Ok(mut latest) = window.state::<PreviewStore>().0.lock() {
                    *latest = Some(frame.clone());
                }
                let _ = window.emit_to(
                    tauri::EventTarget::webview_window(WINDOW_LABEL),
                    PREVIEW_EVENT,
                    frame,
                );
            }
        }
    }
}

fn stitched_thumbnail(chunks: &[RgbaImage], height: u32) -> RgbaImage {
    let width = chunks[0].width();
    let scale = (256.0 / f64::from(width))
        .min(1440.0 / f64::from(height))
        .min(1.0);
    let preview_width = (f64::from(width) * scale).round().max(1.0) as u32;
    let preview_height = (f64::from(height) * scale).round().max(1.0) as u32;
    let mut preview = RgbaImage::new(preview_width, preview_height);
    let mut chunk = 0;
    let mut chunk_top = 0;
    for y in 0..preview_height {
        let source_y = (u64::from(y) * u64::from(height) / u64::from(preview_height)) as u32;
        while source_y - chunk_top >= chunks[chunk].height() {
            chunk_top += chunks[chunk].height();
            chunk += 1;
        }
        for x in 0..preview_width {
            let source_x = (u64::from(x) * u64::from(width) / u64::from(preview_width)) as u32;
            preview.put_pixel(
                x,
                y,
                *chunks[chunk].get_pixel(source_x, source_y - chunk_top),
            );
        }
    }
    preview
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mask_covers_the_display_outside_the_crop_without_covering_source_pixels() {
        let screen = Bounds {
            left: -800,
            top: -100,
            right: 0,
            bottom: 500,
        };
        let crop = Bounds {
            left: -800,
            top: 0,
            right: -200,
            bottom: 400,
        };
        let masks = mask_around_selection(screen, crop);
        assert_eq!(masks.len(), 3);
        let area = |bounds: Bounds| (bounds.right - bounds.left) * (bounds.bottom - bounds.top);
        for (index, mask) in masks.iter().copied().enumerate() {
            assert!(!intersects(mask, crop));
            assert!(masks[..index].iter().all(|other| !intersects(mask, *other)));
        }
        assert_eq!(
            masks.into_iter().map(area).sum::<i32>() + area(crop),
            area(screen)
        );
    }

    #[test]
    fn mask_does_not_extend_into_the_menu_bar_when_the_crop_crosses_it() {
        let work_area = Bounds {
            left: 0,
            top: 39,
            right: 1440,
            bottom: 860,
        };
        let crop = Bounds {
            left: 20,
            top: 20,
            right: 1320,
            bottom: 680,
        };
        let masks = mask_around_selection(work_area, crop);
        assert_eq!(masks.len(), 3);
        assert!(masks
            .iter()
            .all(|mask| mask.top >= work_area.top && !intersects(*mask, crop)));
    }

    #[test]
    fn guided_controls_leave_the_crop_clear_on_a_secondary_display() {
        let displays = [CaptureResult {
            id: 2,
            x: -1920,
            y: -200,
            path: String::new(),
            width: 3840,
            height: 2160,
            scale_factor: 2.0,
            desktop_width: 1920,
            desktop_height: 1080,
            top_safe_inset: 0,
            suggested_selection: None,
            windows: Vec::new(),
        }];
        let selection = CaptureSelection {
            x: 180.45,
            y: 120.0,
            w: 900.25,
            h: 580.0,
        };
        let crop = selection_bounds(&displays[0], &selection);
        let layout =
            guided_layout(&displays, &displays[0], selection, &WorkAreas::default()).unwrap();
        let actions = layout.actions.unwrap();
        let preview = layout.preview.bounds;
        assert_eq!(
            actions.top,
            crop.bottom + if cfg!(target_os = "windows") { 4 } else { 2 }
        );
        assert!(!layout.actions_above());
        assert_eq!(actions.right, crop.right);
        assert!(preview.left > crop.right);
        assert!(!intersects(actions, preview));
        assert_eq!(layout.edges.len(), 4);
        for edge in layout.edges {
            assert!(!intersects(edge, crop));
        }
        assert!(crop.contains((f64::from(crop.left), f64::from(crop.top))));
        assert!(!crop.contains((f64::from(crop.right), f64::from(crop.top))));
        assert!(!crop.contains((f64::from(crop.left), f64::from(crop.bottom))));
    }

    #[test]
    fn guided_capture_requires_room_for_a_preview_and_can_use_a_compact_one() {
        let display = CaptureResult {
            id: 1,
            x: 0,
            y: 0,
            path: String::new(),
            width: 1440,
            height: 900,
            scale_factor: 1.0,
            desktop_width: 1440,
            desktop_height: 900,
            top_safe_inset: 0,
            suggested_selection: None,
            windows: Vec::new(),
        };
        let roomy = CaptureSelection {
            x: 170.0,
            y: 125.0,
            w: 1100.0,
            h: 650.0,
        };
        let layout = guided_layout(&[], &display, roomy.clone(), &WorkAreas::default()).unwrap();
        assert!(layout.has_separate_actions());
        assert!(layout.preview.bounds.left > 1270);
        assert_eq!(
            layout.preview.bounds.right - layout.preview.bounds.left,
            136
        );

        let dock = WorkAreas {
            bounds: vec![(
                (0, 0),
                Bounds {
                    left: 0,
                    top: 25,
                    right: 1440,
                    bottom: 792,
                },
            )],
            ..WorkAreas::default()
        };
        let layout = guided_layout(&[], &display, roomy, &dock).unwrap();
        assert!(layout.actions_above());
        assert_eq!(layout.actions.unwrap().bottom, 123);

        let cramped = CaptureSelection {
            x: 10.0,
            y: 100.0,
            w: 1420.0,
            h: 700.0,
        };
        assert!(guided_layout(&[], &display, cramped, &WorkAreas::default()).is_none());
    }

    #[test]
    fn pause_can_resume_and_the_first_final_action_wins() {
        let session = CaptureSession::new(true, false);
        assert!(session.act(CaptureAction::Stop));
        assert_eq!(session.request(), CaptureRequest::Pause);
        assert!(session.set_stage(CaptureStage::Paused));
        assert!(session.act(CaptureAction::Resume));
        assert_eq!(session.request(), CaptureRequest::Scroll);
        assert!(session.act(CaptureAction::Cancel));
        assert!(!session.act(CaptureAction::Confirm));
        assert!(session.is_cancelled());
    }

    #[test]
    fn fits_beside_the_crop_even_on_a_scaled_display_with_a_negative_origin() {
        let display = Bounds {
            left: -1920,
            right: 0,
            top: -180,
            bottom: 900,
        };
        let selection = Bounds {
            left: -1900,
            right: -500,
            top: -168,
            bottom: 884,
        };
        let controls = beside_selection(display, selection, 1.5, None).unwrap();
        assert!(controls.preview);
        assert!(controls.bounds.left > selection.right && controls.bounds.right < display.right);
        assert_eq!(controls.bounds.right - controls.bounds.left, 384);
        assert_eq!(controls.bounds.bottom - controls.bounds.top, 540);
    }

    #[test]
    fn refuses_to_put_the_controls_over_a_full_display_crop() {
        let display = Bounds {
            left: 0,
            right: 1920,
            top: 0,
            bottom: 1080,
        };
        assert_eq!(beside_selection(display, display, 1.0, None), None);
    }

    #[test]
    fn prefers_a_narrower_right_preview_to_a_larger_left_preview() {
        let display = Bounds {
            left: 0,
            right: 1200,
            top: 0,
            bottom: 800,
        };
        let selection = Bounds {
            left: 420,
            right: 980,
            top: 50,
            bottom: 750,
        };
        let controls = beside_selection(display, selection, 1.0, None).unwrap();
        assert!(controls.preview);
        assert!(controls.bounds.left > selection.right);
        assert_eq!(controls.bounds.right - controls.bounds.left, 200);
    }

    #[test]
    fn thumbnail_represents_all_committed_chunks_in_output_order() {
        let top = image::Rgba([20, 40, 60, 255]);
        let bottom = image::Rgba([90, 110, 140, 255]);
        let chunks = [
            RgbaImage::from_pixel(2, 3, top),
            RgbaImage::from_pixel(2, 4, bottom),
        ];
        let normal = stitched_thumbnail(&chunks, 7);
        assert_eq!(normal.dimensions(), (2, 7));
        assert_eq!(normal.get_pixel(0, 2), &top);
        assert_eq!(normal.get_pixel(0, 3), &bottom);
    }

    #[test]
    fn preview_size_stays_bounded_for_a_very_long_capture() {
        let thumbnail = stitched_thumbnail(&[RgbaImage::new(400, 6000)], 6000);
        assert_eq!(thumbnail.dimensions(), (96, 1440));
    }

    #[test]
    fn places_full_display_controls_on_another_monitor() {
        let display = |id, x| CaptureResult {
            id,
            x,
            y: 0,
            path: String::new(),
            width: 1920,
            height: 1080,
            scale_factor: 1.0,
            desktop_width: 1920,
            desktop_height: 1080,
            top_safe_inset: 0,
            suggested_selection: None,
            windows: Vec::new(),
        };
        let captures = [display(1, 0), display(2, -1920)];
        let controls = place_controls(
            &captures,
            &captures[0],
            Bounds {
                left: 0,
                top: 0,
                right: 1920,
                bottom: 1080,
            },
            None,
            &WorkAreas::default(),
        )
        .unwrap();
        assert!(controls.bounds.left >= -1920 && controls.bounds.right <= 0);
    }
}
