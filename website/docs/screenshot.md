---
sidebar_position: 4
---

# Screenshots and screen recording

Press **Cmd+Shift+S** on macOS or **Ctrl+Shift+S** on Windows and Linux, or use the screenshot item in the Clipo menu. The shortcut can be changed in Settings. The mode bar opens in **Screenshot** mode.

## Screenshot

- Drag to select an area, click a highlighted window to select it, or double-click before selecting to select the current display. You can drag a normal screenshot selection across displays.
- Use the toolbar for shapes, arrows, freehand drawing, text, and numbered markers. Click a mark to select it. Drag it to move it, or use its handles when the mark supports resizing. Double-click existing text to edit it in place.
- Press **Enter** to copy the selection, or use the toolbar to confirm with your chosen output preference or to save to a selected file. Press **Esc** to cancel.

## Scrolling screenshot

1. Switch to **Scrolling screenshot** and select a scrollable area on a single display.
2. Click **Start scrolling**. Move the pointer inside the selection to scroll down automatically. Move it outside or click **Stop scrolling** to pause. Click **Resume scrolling** to continue the same capture.
3. Review the stitched image in the live preview. At the bottom, scrolling stops and the preview stays open. Click the checkmark to copy or the cross to cancel.
4. If the first frames cannot be aligned, select a different area or press **Enter** to copy the current selection. If alignment is lost after some frames have been stitched, the preview retains the verified portion for confirmation.

## Screen recording

If **Record screen** is offered, choose it and select an area on one display. Start from the selection toolbar. During the three-second countdown, Clipo prepares native capture and builds the recording border and mask in the background. When the countdown ends, Clipo shows the prepared decorations, hides the selection overlay, and starts capture. Use **Cancel** or **Esc** to return to the selection, or **Skip** to request recording immediately.

Before starting, choose **Microphone** for narration, **System audio** for computer playback, or both. Both switches start off for a new capture. Clipo uses the default microphone and, on Windows, the default playback device. On macOS, allow microphone access when prompted. The MP4 includes the selected audio sources and omits the time spent paused.

If the capture system still needs time when the countdown ends, Clipo shows **Starting recording…**. The red dot and timer appear once the capture system confirms recording has begun. Stop from the recording controls, then review the recording before saving. Availability depends on the platform and its capture APIs.

If recording fails to start, Clipo returns to the selected area and shows the reason. Select **Retry recording** to start a new countdown with the same selection.

## macOS permissions

Enable **Clipo** in **System Settings → Privacy & Security → Screen & System Audio Recording**. Restart Clipo if macOS requests it. Automatic scrolling also requires **Accessibility** permission so Clipo can send scroll events to the selected app.

## Implementation and verification

Clipo freezes screens before showing the capture overlay. On macOS, it reuses prepared overlay windows, skips AppKit's appearance animation and keeps a native preview visible while the WebView presents its first frame. Dismissing a capture started in another app hands focus back to that app. Temporary frames are kept in the system temporary directory and cleared at the end of the capture. If a capture overlay misses its readiness deadline, Clipo retries just that overlay using the same frozen image. On macOS, the retry can reveal the native preview while the WebView restarts. An overlay that still fails is discarded so the next capture can create a fresh one.

Automated checks cover frame readiness, overlay reuse, annotation editing, scrolling stitch behavior, and the recording countdown and startup states. Run desktop acceptance checks on single and multiple displays, including a Retina display, a fullscreen source app, and repeated keyboard starts and cancellations. For recording, check regular countdown, Skip, and cancellation, and confirm the first video frame is free of the selection overlay and recording controls. These compositor checks need an authorized desktop session.

Audio tests cover source selection and sample timing across pause and resume. On each platform, use the exported MP4 to check microphone only, system audio only, and both sources. In the last case, pause with both sources active, then resume and confirm both are audible before and after the pause and that the paused interval is absent.

For clipboard, knowledge and chat features, see the [User Guide](./user-guide.md).
