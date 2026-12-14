use super::{
    Bounds, CaptureAction, CaptureSession, CaptureStage, GuidedLayout, PreviewPublisher,
    ScrollControlLabels,
};
use objc2::{
    define_class, msg_send, rc::Retained, runtime::NSObjectProtocol, sel, AnyThread, ClassType,
    DefinedClass, MainThreadMarker, MainThreadOnly,
};
use objc2_app_kit::{
    NSBackingStoreType, NSButton, NSCellImagePosition, NSColor, NSFloatingWindowLevel, NSFont,
    NSImage, NSImageView, NSPanel, NSScreen, NSScrollView, NSTextField, NSView,
    NSWindowCollectionBehavior, NSWindowStyleMask,
};
use objc2_foundation::{NSData, NSObject, NSPoint, NSRect, NSSize, NSString};
use std::cell::RefCell;
use std::sync::{Arc, Weak};

thread_local! {
    static PANELS: RefCell<Option<Panels>> = const { RefCell::new(None) };
    static RECORDING_DECORATIONS: RefCell<Vec<(Retained<NSPanel>, NSRect)>> = const { RefCell::new(Vec::new()) };
}

pub(crate) struct SelectionDecorations(tauri::AppHandle);

impl SelectionDecorations {
    pub(super) async fn prepare(
        app: &tauri::AppHandle,
        mask: Vec<Bounds>,
        edges: Vec<Bounds>,
    ) -> tauri::Result<Self> {
        let (send, receive) = tokio::sync::oneshot::channel();
        app.run_on_main_thread(move || {
            let prepared = MainThreadMarker::new().is_some_and(|mtm| {
                let Some(display) = NSScreen::screens(mtm).firstObject() else {
                    return false;
                };
                let primary = display.frame();
                let desktop_top = primary.origin.y + primary.size.height;
                let blue = NSColor::colorWithSRGBRed_green_blue_alpha(0.23, 0.51, 0.96, 1.0);
                let black = NSColor::blackColor();
                let windows = mask
                    .into_iter()
                    .map(|bounds| (bounds, &*black, 0.36))
                    .chain(edges.into_iter().map(|bounds| (bounds, &*blue, 1.0)))
                    .map(|(bounds, color, alpha)| {
                        decoration_panel(mtm, bounds, desktop_top, color, alpha)
                    })
                    .collect();
                RECORDING_DECORATIONS.set(windows);
                true
            });
            let _ = send.send(prepared);
        })?;
        if receive.await.unwrap_or(false) {
            Ok(Self(app.clone()))
        } else {
            Err(std::io::Error::other("Could not prepare the recording selection").into())
        }
    }

    pub(crate) async fn show(&self) -> tauri::Result<()> {
        let (send, receive) = tokio::sync::oneshot::channel();
        self.0.run_on_main_thread(move || {
            RECORDING_DECORATIONS.with_borrow(|windows| {
                for (panel, frame) in windows {
                    show_decoration(panel, *frame);
                }
            });
            let _ = send.send(());
        })?;
        receive
            .await
            .map_err(|error| tauri::Error::Io(std::io::Error::other(error)))
    }
}

impl Drop for SelectionDecorations {
    fn drop(&mut self) {
        let _ = self.0.run_on_main_thread(|| {
            RECORDING_DECORATIONS.with_borrow_mut(|windows| {
                for (window, _) in windows.drain(..) {
                    window.close();
                }
            });
        });
    }
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Weak<CaptureSession>]
    struct ScrollCaptureTarget;

    impl ScrollCaptureTarget {
        #[unsafe(method(performCaptureAction:))]
        fn perform_action(&self, sender: &NSButton) {
            let Some(session) = self.ivars().upgrade() else { return };
            let action = match sender.tag() {
                0 => match session.stage() {
                    CaptureStage::Scrolling => CaptureAction::Stop,
                    CaptureStage::Paused => CaptureAction::Resume,
                    CaptureStage::Bottom | CaptureStage::Partial => return,
                },
                1 => CaptureAction::Confirm,
                _ => CaptureAction::Cancel,
            };
            if session.act(action) {
                sender.setEnabled(false);
            }
        }
    }
);

define_class!(
    #[unsafe(super(NSPanel))]
    #[thread_kind = MainThreadOnly]
    struct CaptureDecorationPanel;

    impl CaptureDecorationPanel {
        #[unsafe(method(constrainFrameRect:toScreen:))]
        fn preserve_capture_coordinates(&self, frame: NSRect, _screen: Option<&NSScreen>) -> NSRect {
            frame
        }
    }
);

struct Buttons {
    status: Retained<NSTextField>,
    hint: Retained<NSView>,
    stop: Retained<NSButton>,
}

struct Panels {
    windows: Vec<Retained<NSPanel>>,
    image: Retained<NSImageView>,
    scroll: Retained<NSScrollView>,
    buttons: Buttons,
    labels: ScrollControlLabels,
    _target: Retained<ScrollCaptureTarget>,
}

impl Drop for Panels {
    fn drop(&mut self) {
        for panel in &self.windows {
            panel.close();
        }
    }
}

pub struct GuidedControls {
    app: tauri::AppHandle,
}

impl GuidedControls {
    pub async fn show(
        app: &tauri::AppHandle,
        layout: GuidedLayout,
        session: &Arc<CaptureSession>,
        labels: ScrollControlLabels,
    ) -> tauri::Result<Self> {
        let target = Arc::downgrade(session);
        let (send, receive) = tokio::sync::oneshot::channel();
        app.run_on_main_thread(move || {
            let shown = MainThreadMarker::new()
                .and_then(|mtm| Panels::new(mtm, layout, target, labels))
                .is_some_and(|panels| {
                    PANELS.set(Some(panels));
                    true
                });
            let _ = send.send(shown);
        })?;
        if !receive.await.unwrap_or(false) {
            return Err(tauri::Error::Io(std::io::Error::other(
                "Unable to open the scrolling capture panels",
            )));
        }
        Ok(Self { app: app.clone() })
    }

    pub fn preview_publisher(&self) -> Option<PreviewPublisher> {
        Some(PreviewPublisher::for_native_panel(self.app.clone()))
    }
}

impl Drop for GuidedControls {
    fn drop(&mut self) {
        let _ = self.app.run_on_main_thread(|| PANELS.set(None));
    }
}

impl Panels {
    fn new(
        mtm: MainThreadMarker,
        layout: GuidedLayout,
        session: Weak<CaptureSession>,
        labels: ScrollControlLabels,
    ) -> Option<Self> {
        let primary = NSScreen::screens(mtm).firstObject()?.frame();
        let desktop_top = primary.origin.y + primary.size.height;
        let target = ScrollCaptureTarget::alloc(mtm).set_ivars(session);
        let target: Retained<ScrollCaptureTarget> = unsafe { msg_send![super(target), init] };

        let preview_bounds = layout.preview.bounds;
        let preview = panel(mtm, preview_bounds, desktop_top);
        make_transparent(&preview);
        let mask: Vec<_> = layout
            .mask
            .iter()
            .copied()
            .map(|bounds| decoration_panel(mtm, bounds, desktop_top, &NSColor::blackColor(), 0.50))
            .collect();
        let mut windows = vec![preview.clone()];
        let (controls, action_bounds) = match layout.actions {
            Some(bounds) => {
                let controls = panel(mtm, bounds, desktop_top);
                make_transparent(&controls);
                windows.push(controls.clone());
                (controls, bounds)
            }
            None => (preview.clone(), preview_bounds),
        };
        let bar_height =
            if layout.actions.is_none() && preview_bounds.right - preview_bounds.left < 200 {
                98.0
            } else {
                72.0
            };
        let content = controls.contentView()?;
        let width = f64::from(action_bounds.right - action_bounds.left);
        let bar_top = f64::from(action_bounds.bottom - action_bounds.top);
        let status = NSTextField::labelWithString(&NSString::from_str(&labels.hint), mtm);
        status.setFont(Some(&NSFont::systemFontOfSize(12.0)));
        status.setTextColor(Some(&NSColor::whiteColor()));
        status.setAlignment(objc2_app_kit::NSTextAlignment::Center);
        let icon_width = 32.0;
        let compact = bar_height > 72.0;
        let tray_width = if compact { width } else { 176.0 };
        let tray_height = if compact { 64.0 } else { 32.0 };
        let (tray_y, hint_y) = if layout.actions_above() {
            (0.0, tray_height + 4.0)
        } else if layout.actions.is_some() {
            (bar_top - tray_height, bar_top - tray_height - 26.0)
        } else {
            (bar_top - 28.0 - tray_height, bar_top - 24.0)
        };
        let hint_width = (status.intrinsicContentSize().width + 16.0).min(width);
        let hint = NSView::initWithFrame(
            NSView::alloc(mtm),
            rect(width - hint_width, hint_y, hint_width, 22.0),
        );
        round_surface(&hint, &toolbar_color(), 6.0);
        status.setFrame(rect(8.0, 3.0, hint_width - 16.0, 16.0));
        status.setToolTip(Some(&NSString::from_str(&labels.hint)));
        hint.addSubview(&status);
        content.addSubview(&hint);

        let tray = NSView::initWithFrame(
            NSView::alloc(mtm),
            rect(width - tray_width, tray_y, tray_width, tray_height),
        );
        round_surface(&tray, &toolbar_color(), 10.0);
        content.addSubview(&tray);
        let button = |tag, title: &str, x, y, w| {
            let button = unsafe {
                NSButton::buttonWithTitle_target_action(
                    &NSString::from_str(title),
                    Some(&target),
                    Some(sel!(performCaptureAction:)),
                    mtm,
                )
            };
            button.setTag(tag);
            button.setBordered(false);
            button.setFrame(rect(x, y, w, 26.0));
            tray.addSubview(&button);
            button
        };
        let stop_width = if compact { tray_width - 8.0 } else { 104.0 };
        let stop = button(0, &labels.stop, 4.0, tray_height - 29.0, stop_width);
        round_surface(&stop, &NSColor::whiteColor(), 7.0);
        set_title_color(&stop, &NSColor::blackColor());
        let left = if compact {
            tray_width - icon_width * 2.0 - 4.0
        } else {
            4.0 + stop_width
        };
        let cancel = button(2, "×", left, 3.0, icon_width);
        set_button_icon(&cancel, "xmark", &NSString::from_str(&labels.cancel));
        let confirm = button(1, "✓", left + icon_width, 3.0, icon_width);
        set_button_icon(&confirm, "checkmark", &NSString::from_str(&labels.confirm));

        let preview_height = f64::from(preview_bounds.bottom - preview_bounds.top)
            - if layout.actions.is_none() {
                bar_height
            } else {
                0.0
            };
        let preview_width = f64::from(preview_bounds.right - preview_bounds.left);
        let scroll = NSScrollView::initWithFrame(
            NSScrollView::alloc(mtm),
            rect(0.0, 0.0, preview_width, preview_height),
        );
        scroll.setHasVerticalScroller(true);
        scroll.setDrawsBackground(false);
        round_surface(&scroll, &toolbar_color(), 10.0);
        let image = NSImageView::initWithFrame(
            NSImageView::alloc(mtm),
            rect(0.0, 0.0, preview_width, preview_height),
        );
        image.setImageScaling(objc2_app_kit::NSImageScaling::ScaleProportionallyUpOrDown);
        scroll.setDocumentView(Some(&image));
        preview.contentView()?.addSubview(&scroll);

        let border_color = NSColor::colorWithSRGBRed_green_blue_alpha(0.23, 0.51, 0.96, 1.0);
        let edges: Vec<_> = layout
            .edges
            .into_iter()
            .map(|bounds| decoration_panel(mtm, bounds, desktop_top, &border_color, 1.0))
            .collect();
        for (panel, expected) in &mask {
            show_decoration(panel, *expected);
        }
        for panel in &windows {
            panel.orderFrontRegardless();
        }
        for (panel, expected) in &edges {
            show_decoration(panel, *expected);
        }
        windows.extend(mask.into_iter().chain(edges).map(|(panel, _)| panel));
        Some(Self {
            windows,
            image,
            scroll,
            buttons: Buttons { status, hint, stop },
            labels,
            _target: target,
        })
    }
}

fn panel(mtm: MainThreadMarker, bounds: Bounds, desktop_top: f64) -> Retained<NSPanel> {
    let frame = panel_frame(bounds, desktop_top);
    let panel = NSPanel::initWithContentRect_styleMask_backing_defer(
        NSPanel::alloc(mtm),
        frame,
        NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel,
        NSBackingStoreType::Buffered,
        false,
    );
    configure_panel(&panel, frame);
    panel
}

fn decoration_panel(
    mtm: MainThreadMarker,
    bounds: Bounds,
    desktop_top: f64,
    color: &NSColor,
    alpha: f64,
) -> (Retained<NSPanel>, NSRect) {
    let frame = panel_frame(bounds, desktop_top);
    let panel: Retained<CaptureDecorationPanel> = unsafe {
        msg_send![
            CaptureDecorationPanel::alloc(mtm),
            initWithContentRect: frame,
            styleMask: NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel,
            backing: NSBackingStoreType::Buffered,
            defer: false
        ]
    };
    configure_panel(&panel, frame);
    panel.setIgnoresMouseEvents(true);
    panel.setBackgroundColor(Some(color));
    panel.setAlphaValue(alpha);
    (panel.into_super(), frame)
}

fn configure_panel(panel: &NSPanel, frame: NSRect) {
    // The Retained owner closes and releases the panel explicitly.
    unsafe { panel.setReleasedWhenClosed(false) };
    panel.setFrame_display(frame, false);
    panel.setBecomesKeyOnlyIfNeeded(true);
    panel.setFloatingPanel(true);
    panel.setHasShadow(false);
    panel.setHidesOnDeactivate(false);
    panel.setLevel(NSFloatingWindowLevel);
    panel.setCollectionBehavior(
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::FullScreenAuxiliary
            | NSWindowCollectionBehavior::IgnoresCycle,
    );
}

fn show_decoration(panel: &NSPanel, intended: NSRect) {
    panel.orderFrontRegardless();
    let actual = panel.frame();
    if !frame_within_bounds(actual, intended) {
        panel.orderOut(None);
        log::warn!("Skipped a screenshot decoration with mismatched bounds: {actual:?}, expected {intended:?}");
    }
}

fn frame_within_bounds(actual: NSRect, intended: NSRect) -> bool {
    actual.origin.x >= intended.origin.x
        && actual.origin.y >= intended.origin.y
        && actual.origin.x + actual.size.width <= intended.origin.x + intended.size.width
        && actual.origin.y + actual.size.height <= intended.origin.y + intended.size.height
}

pub(super) fn update_stage(app: &tauri::AppHandle, stage: CaptureStage) {
    let _ = app.run_on_main_thread(move || {
        PANELS.with_borrow(|panels| {
            let Some(panels) = panels else { return };
            let labels = &panels.labels;
            let (status, action, enabled) = match stage {
                CaptureStage::Scrolling => (&labels.hint, &labels.stop, true),
                CaptureStage::Paused => (&labels.paused, &labels.resume, true),
                CaptureStage::Bottom => (&labels.bottom, &labels.resume, false),
                CaptureStage::Partial => (&labels.partial, &labels.resume, false),
            };
            let buttons = &panels.buttons;
            let status = NSString::from_str(status);
            buttons.status.setStringValue(&status);
            buttons.status.setToolTip(Some(&status));
            let hint = buttons.hint.frame();
            let right = hint.origin.x + hint.size.width;
            let width = (buttons.status.intrinsicContentSize().width + 16.0).min(right);
            buttons
                .hint
                .setFrame(rect(right - width, hint.origin.y, width, hint.size.height));
            buttons.status.setFrame(rect(8.0, 3.0, width - 16.0, 16.0));
            buttons.stop.setTitle(&NSString::from_str(action));
            buttons.stop.setEnabled(enabled);
        });
    });
}

pub(super) fn publish(app: &tauri::AppHandle, png: Vec<u8>) {
    let _ = app.run_on_main_thread(move || {
        PANELS.with_borrow(|panels| {
            let Some(panels) = panels else { return };
            let Some(image) = NSImage::initWithData(NSImage::alloc(), &NSData::with_bytes(&png))
            else {
                return;
            };
            let clip = panels.scroll.contentView();
            let previous = clip.bounds();
            let width = previous.size.width;
            let size = image.size();
            let height = (width * size.height / size.width).max(1.0);
            let previous_height = panels.image.frame().size.height;
            panels.image.setFrame(rect(0.0, 0.0, width, height));
            panels.image.setImage(Some(&image));
            let offset = if previous.origin.y <= 12.0 {
                0.0
            } else {
                (previous.origin.y + height - previous_height).max(0.0)
            };
            clip.scrollToPoint(NSPoint::new(0.0, offset));
            panels.scroll.reflectScrolledClipView(&clip);
        });
    });
}

fn make_transparent(panel: &NSPanel) {
    panel.setOpaque(false);
    panel.setBackgroundColor(Some(&NSColor::clearColor()));
}

fn toolbar_color() -> Retained<NSColor> {
    NSColor::colorWithSRGBRed_green_blue_alpha(0.09, 0.09, 0.09, 0.95)
}

fn round_surface(view: &NSView, color: &NSColor, radius: f64) {
    view.setWantsLayer(true);
    if let Some(layer) = view.layer() {
        // The layer is already provided by AppKit. Use its public setters without
        // enabling extra framework features solely for these two properties.
        let color = color.CGColor();
        unsafe {
            let _: () = msg_send![&*layer, setBackgroundColor: &*color];
            let _: () = msg_send![&*layer, setCornerRadius: radius];
        }
        layer.setMasksToBounds(true);
    }
}

fn set_title_color(button: &NSButton, color: &NSColor) {
    if button.respondsToSelector(sel!(setContentTintColor:)) {
        button.setContentTintColor(Some(color));
    }
}

fn set_button_icon(button: &NSButton, symbol: &str, label: &NSString) {
    button.setToolTip(Some(label));
    set_title_color(button, &NSColor::whiteColor());
    let has_system_symbols: bool = unsafe {
        msg_send![NSImage::class(), respondsToSelector: sel!(imageWithSystemSymbolName:accessibilityDescription:)]
    };
    if has_system_symbols {
        if let Some(icon) = NSImage::imageWithSystemSymbolName_accessibilityDescription(
            &NSString::from_str(symbol),
            Some(label),
        ) {
            button.setTitle(&NSString::from_str(""));
            button.setImage(Some(&icon));
            button.setImagePosition(NSCellImagePosition::ImageOnly);
        }
    }
}

fn panel_frame(bounds: Bounds, desktop_top: f64) -> NSRect {
    rect(
        f64::from(bounds.left),
        desktop_top - f64::from(bounds.bottom),
        f64::from(bounds.right - bounds.left),
        f64::from(bounds.bottom - bounds.top),
    )
}

fn rect(x: f64, y: f64, width: f64, height: f64) -> NSRect {
    NSRect::new(NSPoint::new(x, y), NSSize::new(width, height))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_top_dimmer_shifted_down_cannot_be_shown_over_the_capture() {
        let intended = rect(0.0, 600.0, 1600.0, 300.0);
        let displaced = rect(0.0, 561.0, 1600.0, 300.0);
        assert!(!frame_within_bounds(displaced, intended));
        assert!(frame_within_bounds(intended, intended));
    }

    #[test]
    fn native_panels_keep_capture_bounds_on_displays_above_and_left_of_the_main_screen() {
        let frame = panel_frame(
            Bounds {
                left: -700,
                top: -340,
                right: -420,
                bottom: -268,
            },
            900.0,
        );
        assert_eq!(frame, rect(-700.0, 1168.0, 280.0, 72.0));
    }
}
