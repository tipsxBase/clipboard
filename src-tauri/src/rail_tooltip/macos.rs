use super::Hint;
use objc2::{define_class, msg_send, rc::Retained, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
    NSBox, NSBoxType, NSColor, NSFont, NSTextField, NSTitlePosition, NSView, NSWindowOrderingMode,
};
use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};
use std::cell::RefCell;

define_class!(
    #[unsafe(super(NSBox))]
    #[thread_kind = MainThreadOnly]
    struct ClipoRailHint;

    impl ClipoRailHint {
        // Hit testing must reach the drawing underneath, including the first click.
        #[unsafe(method(hitTest:))]
        fn hit_test(&self, _point: NSPoint) -> *mut NSView {
            std::ptr::null_mut()
        }
    }
);

thread_local! {
    static ACTIVE: RefCell<Option<Retained<ClipoRailHint>>> = const { RefCell::new(None) };
}

pub(super) fn hide() {
    if let Some(view) = ACTIVE.take() {
        view.removeFromSuperview();
    }
}

pub(super) fn show(mtm: MainThreadMarker, root: &NSView, hint: &Hint) -> Option<()> {
    let bounds = root.bounds();
    let (x, center) = hint.anchor(bounds.size.width, bounds.size.height)?;
    let available = bounds.size.width - x - 4.0;
    if available < 48.0 {
        return None;
    }
    let label = NSTextField::wrappingLabelWithString(&NSString::from_str(&hint.text), mtm);
    label.setFont(Some(&NSFont::systemFontOfSize(12.0)));
    // intrinsicContentSize omits the text field's alignment insets. fittingSize
    // includes them and measures wrapped rows at the available line width.
    let padding = 10.0;
    let insets = label.alignmentRectInsets();
    label.setPreferredMaxLayoutWidth(available - 2.0 * padding - insets.left - insets.right);
    let size = label.fittingSize();
    let width = (size.width.ceil() + 2.0 * padding).min(available);
    let height = size.height.ceil() + 12.0;
    if height > bounds.size.height {
        return None;
    }
    let top = (center - height / 2.0).clamp(0.0, bounds.size.height - height);
    let y = if root.isFlipped() {
        top
    } else {
        bounds.size.height - top - height
    };
    let frame = NSRect::new(
        NSPoint::new(bounds.origin.x + x, bounds.origin.y + y),
        NSSize::new(width, height),
    );
    let bubble: Retained<ClipoRailHint> =
        unsafe { msg_send![ClipoRailHint::alloc(mtm), initWithFrame: frame] };
    bubble.setBoxType(NSBoxType::Custom);
    bubble.setTitlePosition(NSTitlePosition::NoTitle);
    bubble.setContentViewMargins(NSSize::new(0.0, 0.0));
    bubble.setBorderWidth(0.0);
    bubble.setCornerRadius(6.0);
    let ink = NSColor::colorWithSRGBRed_green_blue_alpha(0.1, 0.1, 0.1, 1.0);
    let paper = NSColor::colorWithSRGBRed_green_blue_alpha(0.98, 0.98, 0.98, 1.0);
    bubble.setFillColor(if hint.dark { &paper } else { &ink });
    label.setTextColor(Some(if hint.dark { &ink } else { &paper }));
    let content = bubble.contentView()?;
    let inner = content.bounds().size;
    let field_width = width - 2.0 * padding;
    label.setFrame(NSRect::new(
        NSPoint::new(
            (inner.width - field_width) / 2.0,
            (inner.height - size.height.ceil()) / 2.0,
        ),
        NSSize::new(field_width, size.height.ceil()),
    ));
    content.addSubview(&label);
    bubble.setWantsLayer(true);
    root.addSubview_positioned_relativeTo(&bubble, NSWindowOrderingMode::Above, None);
    ACTIVE.set(Some(bubble));
    Some(())
}
