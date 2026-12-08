use crate::scroll_controls::{CaptureRequest, CaptureSession, CaptureStage};
use crate::file_manager::FileManager;
use crate::models::CaptureResult;
use crate::scroll_controls::PreviewPublisher;
use image::{GenericImageView, RgbaImage};
use screenshots::Screen;
use std::fs::{File, OpenOptions};
use std::io::{self, Write};
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::Runtime;

/// 检查 macOS 屏幕录制权限
#[cfg(target_os = "macos")]
pub fn check_screen_recording_permission() -> bool {
    // Use CGPreflightScreenCaptureAccess (macOS 10.15+) to check
    // whether the app already has screen recording permission,
    // without triggering the system permission prompt.
    extern "C" {
        fn CGPreflightScreenCaptureAccess() -> bool;
    }
    let has_permission = unsafe { CGPreflightScreenCaptureAccess() };
    log::info!("Screen recording permission check: {}", has_permission);
    has_permission
}

#[cfg(not(target_os = "macos"))]
pub fn check_screen_recording_permission() -> bool {
    true // 非 macOS 平台默认有权限
}

fn create_frozen_frame(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    // EiSen v0.2.8 restricts full-screen temp files. Set the mode before any pixels are written.
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)
}

#[cfg(all(test, unix))]
#[test]
fn frozen_frame_is_owner_only_and_does_not_replace_an_existing_file() {
    use std::os::unix::fs::PermissionsExt;

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("frozen.png");
    let file = create_frozen_frame(&path).unwrap();
    assert_eq!(file.metadata().unwrap().permissions().mode() & 0o077, 0);
    assert_eq!(
        create_frozen_frame(&path).unwrap_err().kind(),
        io::ErrorKind::AlreadyExists
    );
}

#[cfg(all(test, target_os = "macos"))]
#[test]
#[ignore = "requires a desktop session and Screen Recording permission"]
fn native_frozen_frames_preserve_the_raster_for_each_display() {
    assert!(
        check_screen_recording_permission(),
        "this test process lacks macOS Screen Recording permission"
    );

    let expected = Screen::all().unwrap();
    assert!(!expected.is_empty(), "no displays are available");
    let dir = tempfile::tempdir().unwrap();
    let captures = capture_all_screens(dir.path().to_path_buf(), None).unwrap();
    assert_eq!(captures.len(), expected.len());

    for screen in expected {
        let display = screen.display_info;
        let capture = captures
            .iter()
            .find(|capture| capture.id == display.id)
            .unwrap();
        let pixels = std::fs::metadata(&capture.path).unwrap().len();
        assert_eq!(pixels, u64::from(capture.width) * u64::from(capture.height) * 4);
        assert_eq!(
            (capture.desktop_width, capture.desktop_height),
            (display.width, display.height)
        );
        assert!(
            (f64::from(capture.width) - f64::from(display.width) * capture.scale_factor).abs()
                <= 1.0
        );
        assert!(
            (f64::from(capture.height) - f64::from(display.height) * capture.scale_factor).abs()
                <= 1.0
        );
    }
}

pub fn capture_all_screens(
    cache_dir: std::path::PathBuf,
    file_manager: Option<Arc<FileManager>>,
) -> Result<Vec<CaptureResult>, String> {
    let start = Instant::now();

    // 在 macOS 上，确保我们有屏幕录制权限
    #[cfg(target_os = "macos")]
    {
        log::info!("Checking macOS screen recording permissions...");
        // 注意：screenshots crate 会自动请求权限，但用户需要在系统设置中授予权限
        // 如果没有权限，capture() 会失败或返回空白图像
    }

    let screens = Screen::all().map_err(|e| e.to_string())?;
    log::info!("Found {} screens", screens.len());

    // Capture and write each display independently.
    let (results, errors) = std::thread::scope(|s| {
        let mut handles = Vec::with_capacity(screens.len());

        for screen in screens {
            let dir = cache_dir.clone();
            let fm = file_manager.clone();
            handles.push(s.spawn(move || -> Result<CaptureResult, String> {
                let screen_id = screen.display_info.id;
                let capture_start = Instant::now();
                let image = screen
                    .capture()
                    .map_err(|e| format!("Screen {} capture failed: {}", screen_id, e))?;

                let captured_in = capture_start.elapsed();
                let width = image.width();
                let height = image.height();
                let filename = format!(
                    "screenshot_{}_{}.rgba",
                    screen_id,
                    chrono::Local::now().timestamp_nanos_opt().unwrap_or_default()
                );
                let path = dir.join(filename);
                // Frozen frames are read once by the overlay. Write the pixels directly
                // so the shortcut does not wait for PNG compression and decoding.
                let mut file = create_frozen_frame(&path).map_err(|e| e.to_string())?;
                if let Err(error) = file.write_all(image.as_raw()) {
                    drop(file);
                    let _ = std::fs::remove_file(&path);
                    return Err(format!("Screen {screen_id} frame write failed: {error}"));
                }
                drop(file);

                // 添加到文件管理器跟踪列表
                if let Some(fm) = fm {
                    fm.add_temp_file(path.clone(), screen.display_info.id);
                }

                log::info!(
                    "Screen {screen_id} captured in {captured_in:?}; raw frame ready in {:?}",
                    capture_start.elapsed()
                );

                Ok(CaptureResult {
                    id: screen.display_info.id,
                    path: path.to_string_lossy().to_string(),
                    x: screen.display_info.x,
                    y: screen.display_info.y,
                    width: width,
                    height: height,
                    scale_factor: screen.display_info.scale_factor as f64,
                    desktop_width: screen.display_info.width,
                    desktop_height: screen.display_info.height,
                    top_safe_inset: 0,
                    suggested_selection: None,
                    windows: Vec::new(),
                })
            }));
        }

        let mut results = Vec::new();
        let mut errors = Vec::new();
        for handle in handles {
            match handle.join() {
                Ok(res) => match res {
                    Ok(capture) => results.push(capture),
                    Err(e) => {
                        log::error!("Failed to capture screen: {}", e);
                        errors.push(e);
                    }
                },
                Err(_) => {
                    let error = "Screen capture worker panicked".to_string();
                    log::error!("{}", error);
                    errors.push(error);
                }
            }
        }
        (results, errors)
    });

    if !errors.is_empty() {
        if let Some(file_manager) = file_manager {
            let _ = file_manager.delete_all_temp_files();
        }
        return Err(format!(
            "Unable to capture every display: {}",
            errors.join("; ")
        ));
    }

    log::info!("Total capture took {:?}", start.elapsed());
    Ok(results)
}

fn sampled_frame_difference(first: &RgbaImage, second: &RgbaImage) -> f64 {
    if first.dimensions() != second.dimensions() {
        return f64::MAX;
    }
    let (width, height) = first.dimensions();
    let step_x = (width / 48).max(4) as usize;
    let step_y = (height / 36).max(4) as usize;
    let margin_x = width / 12;
    let margin_y = height / 12;
    let mut total = 0_u64;
    let mut samples = 0_u64;

    for y in (margin_y..height.saturating_sub(margin_y)).step_by(step_y) {
        for x in (margin_x..width.saturating_sub(margin_x)).step_by(step_x) {
            let a = first.get_pixel(x, y).0;
            let b = second.get_pixel(x, y).0;
            total += a[0].abs_diff(b[0]) as u64;
            total += a[1].abs_diff(b[1]) as u64;
            total += a[2].abs_diff(b[2]) as u64;
            samples += 3;
        }
    }

    if samples == 0 {
        f64::MAX
    } else {
        total as f64 / samples as f64
    }
}

fn vertical_overlap_score(previous: &RgbaImage, current: &RgbaImage, shift: u32) -> f64 {
    let (width, height) = previous.dimensions();
    if current.dimensions() != (width, height) || shift >= height {
        return f64::MAX;
    }
    let overlap = height - shift;
    // Ignore likely sticky headers and footers. Their pixels do not move with page content and
    // otherwise dominate the overlap score.
    let start_y = (height / 4).min(overlap / 2);
    let end_y = overlap.saturating_sub((height / 12).min(overlap / 6));
    if end_y <= start_y + 4 {
        return f64::MAX;
    }
    let margin_x = width / 10;
    let step_x = (width / 42).max(4) as usize;
    let step_y = (overlap / 30).max(3) as usize;
    let mut total = 0_u64;
    let mut samples = 0_u64;

    for y in (start_y..end_y).step_by(step_y) {
        for x in (margin_x..width.saturating_sub(margin_x)).step_by(step_x) {
            let a = previous.get_pixel(x, y + shift).0;
            let b = current.get_pixel(x, y).0;
            total += a[0].abs_diff(b[0]) as u64;
            total += a[1].abs_diff(b[1]) as u64;
            total += a[2].abs_diff(b[2]) as u64;
            samples += 3;
        }
    }

    if samples == 0 {
        f64::MAX
    } else {
        total as f64 / samples as f64
    }
}

fn detect_vertical_shift(previous: &RgbaImage, current: &RgbaImage) -> Option<u32> {
    let (_, height) = previous.dimensions();
    if current.dimensions() != previous.dimensions() || height < 80 {
        return None;
    }

    let max_shift = height * 9 / 10;
    let scores: Vec<_> = (1..=max_shift)
        .map(|shift| (shift, vertical_overlap_score(previous, current, shift)))
        .collect();
    let &(best_shift, best_score) = scores.iter().min_by(|a, b| a.1.total_cmp(&b.1))?;
    // A different, similarly good offset is common on repeated rows and blank regions.
    let runner_up = scores
        .iter()
        .filter(|(shift, _)| shift.abs_diff(best_shift) > 1)
        .map(|(_, score)| *score)
        .min_by(f64::total_cmp)
        .unwrap_or(f64::MAX)
        .min(vertical_overlap_score(previous, current, 0));
    if best_score <= 24.0 && runner_up - best_score >= 2.0 {
        return Some(best_shift);
    }
    detect_row_voted_shift(previous, current, max_shift)
        .or_else(|| detect_sparse_shift(previous, current, max_shift))
}

const ROW_SIGNATURE_COLUMNS: u32 = 48;
const DENSE_ROW_MIN_WIDTH: u32 = (ROW_SIGNATURE_COLUMNS * 2 - 1) * 8 + 1;

#[derive(Clone, Copy, Default)]
enum RowSampling {
    #[default]
    Sampled,
    Dense,
}

fn unique_row_pairs(
    image: &RgbaImage,
    left: u32,
    right: u32,
    sampling: RowSampling,
) -> std::collections::HashMap<u64, Option<u32>> {
    let mut rows = std::collections::HashMap::new();
    let step_x = match sampling {
        RowSampling::Sampled => ((right - left) / ROW_SIGNATURE_COLUMNS).max(1) as usize,
        RowSampling::Dense => 1,
    };
    let stride = image.width() as usize * 4;
    let range = left as usize * 4..right as usize * 4;
    let pixels = image.as_raw();
    for y in 1..image.height() {
        let offset = y as usize * stride + range.start;
        let row_length = range.len();
        let above = &pixels[offset - stride..offset - stride + row_length];
        let below = &pixels[offset..offset + row_length];
        let mut hash = 0xcbf29ce484222325_u64;
        let mut changes = false;
        for x in (0..row_length).step_by(step_x * 4) {
            let a = u32::from_le_bytes([above[x], above[x + 1], above[x + 2], 0]);
            let b = u32::from_le_bytes([below[x], below[x + 1], below[x + 2], 0]);
            changes |= a != b;
            hash = (hash ^ (u64::from(a) << 32 | u64::from(b))).wrapping_mul(0x100000001b3);
        }
        if changes {
            rows.entry(hash)
                .and_modify(|row| *row = None)
                .or_insert(Some(y));
        }
    }
    rows
}

fn detect_row_voted_shift(
    previous: &RgbaImage,
    current: &RgbaImage,
    max_shift: u32,
) -> Option<u32> {
    // Like scrollshot, let identifiable rows vote for the offset. Vote within
    // strips so a fixed sidebar or changing preview cannot drown out the page.
    let mut agreed_shift = None;
    for strip in 0..8 {
        let left = strip * current.width() / 8;
        let right = (strip + 1) * current.width() / 8;
        let previous_rows = unique_row_pairs(previous, left, right, RowSampling::Sampled);
        let mut votes = vec![0_u32; max_shift as usize + 1];
        for (signature, current_y) in unique_row_pairs(current, left, right, RowSampling::Sampled) {
            if let (Some(&Some(previous_y)), Some(current_y)) =
                (previous_rows.get(&signature), current_y)
            {
                if let Some(shift @ 1..) = previous_y.checked_sub(current_y) {
                    if let Some(count) = votes.get_mut(shift as usize) {
                        *count += 1;
                    }
                }
            }
        }
        let (shift, &count) = votes.iter().enumerate().max_by_key(|&(_, count)| count)?;
        if count < 8 {
            continue;
        }
        if votes
            .iter()
            .enumerate()
            .any(|(other, &other_count)| shift != other && other_count * 2 >= count)
            || agreed_shift.is_some_and(|earlier| earlier != shift)
        {
            return None;
        }
        agreed_shift = Some(shift);
    }
    agreed_shift.map(|shift| shift as u32)
}

fn vertical_edges(image: &RgbaImage) -> Vec<[u32; 8]> {
    let (width, height) = image.dimensions();
    let step_x = (width / 96).max(1) as usize;
    let mut rows = vec![[0; 8]; height as usize];
    for y in 1..height {
        for x in (0..width).step_by(step_x) {
            let a = image.get_pixel(x, y).0;
            let b = image.get_pixel(x, y - 1).0;
            let difference = u32::from(a[0].abs_diff(b[0]))
                + u32::from(a[1].abs_diff(b[1]))
                + u32::from(a[2].abs_diff(b[2]));
            if difference >= 24 {
                rows[y as usize][(u64::from(x) * 8 / u64::from(width)) as usize] += difference;
            }
        }
    }
    rows
}

fn detect_sparse_shift(previous: &RgbaImage, current: &RgbaImage, max_shift: u32) -> Option<u32> {
    let previous = vertical_edges(previous);
    let current = vertical_edges(current);
    let height = current.len();
    let edge_rows: Vec<_> = current
        .iter()
        .enumerate()
        .filter(|(_, row)| row.iter().any(|&energy| energy > 0))
        .collect();
    let energy_prefix = |rows: &[[u32; 8]]| {
        let mut prefix = vec![0_u64];
        for row in rows {
            prefix.push(
                prefix.last().unwrap() + row.iter().map(|&energy| u64::from(energy)).sum::<u64>(),
            );
        }
        prefix
    };
    let previous_energy = energy_prefix(&previous);
    let current_energy = energy_prefix(&current);
    let scores: Vec<_> = (0..=max_shift as usize)
        .filter_map(|shift| {
            let overlap = height - shift;
            let start = (height / 8).min(overlap / 4).max(1);
            let end = overlap - (height / 12).min(overlap / 6);
            let mut shared = 0_u64;
            let mut matched_rows = 0;
            for &(y, row) in &edge_rows {
                if y < start {
                    continue;
                }
                if y >= end {
                    break;
                }
                let shared_row = row
                    .iter()
                    .zip(previous[y + shift])
                    .map(|(&a, b)| u64::from(a.min(b)))
                    .sum::<u64>();
                if shared_row > 0 {
                    shared += shared_row;
                    matched_rows += 1;
                }
            }
            if matched_rows < 3 {
                return None;
            }
            let total = previous_energy[end + shift] - previous_energy[start + shift]
                + current_energy[end]
                - current_energy[start];
            Some((shift, 1.0 - (2 * shared) as f64 / total as f64))
        })
        .collect();
    let &(best_shift, best_score) = scores.iter().min_by(|a, b| a.1.total_cmp(&b.1))?;
    if best_shift == 0 || best_score > 0.28 {
        return None;
    }
    let competing_match = scores.iter().any(|&(shift, score)| {
        (shift == 0 || shift.abs_diff(best_shift) > 1) && score - best_score < 0.12
    });
    (!competing_match).then_some(best_shift as u32)
}

fn fixed_footer_height(previous: &RgbaImage, current: &RgbaImage, shift: u32) -> u32 {
    let (width, height) = current.dimensions();
    let max_footer = (height / 4).min(height - shift);
    let step_x = (width / 48).max(1) as usize;
    let mut footer = 0;
    let mut stationary_evidence = 0;
    for y in (height - max_footer..height).rev() {
        let mut stationary_difference = 0_u64;
        let mut shifted_difference = 0_u64;
        let mut samples = 0_u64;
        for x in (0..width).step_by(step_x) {
            let previous_pixel = previous.get_pixel(x, y).0;
            let stationary = current.get_pixel(x, y).0;
            let shifted = current.get_pixel(x, y - shift).0;
            for channel in 0..3 {
                stationary_difference +=
                    u64::from(previous_pixel[channel].abs_diff(stationary[channel]));
                shifted_difference += u64::from(previous_pixel[channel].abs_diff(shifted[channel]));
            }
            samples += 3;
        }
        if stationary_difference > samples * 2 {
            break;
        }
        if shifted_difference > samples * 6 {
            stationary_evidence += 1;
        }
        footer += 1;
    }
    if footer >= 4 && stationary_evidence >= shift.min(3) {
        footer
    } else {
        0
    }
}

fn append_scrolling_rows(
    chunks: &mut Vec<RgbaImage>,
    previous: &RgbaImage,
    current: &RgbaImage,
    shift: u32,
) {
    let start = scroll_seam(previous, current, shift);
    // Replace overlapping rows below the cut so floating controls near the
    // bottom of an earlier frame do not become part of the document.
    let mut remaining = current.height() - shift - start;
    while remaining > 0 {
        let last = chunks.pop().expect("the previous frame is present");
        if last.height() > remaining {
            chunks.push(
                last.view(0, 0, last.width(), last.height() - remaining)
                    .to_image(),
            );
            break;
        }
        remaining -= last.height();
    }
    chunks.push(
        current
            .view(0, start, current.width(), current.height() - start)
            .to_image(),
    );
}

fn scroll_seam(previous: &RgbaImage, current: &RgbaImage, shift: u32) -> u32 {
    let overlap = current.height() - shift;
    let limit = overlap - fixed_footer_height(previous, current, shift);
    let center = (overlap / 2).min(limit);
    let radius = overlap / 6;
    let step_x = (current.width() / 160).max(1) as usize;
    // Search around the middle of the overlap, where the previous frame's
    // footer and the next frame's sticky header are least likely to intrude.
    (center.saturating_sub(radius)..=(center + radius).min(limit))
        .min_by_key(|&row| {
            let mut difference = 0_u64;
            for y in row.saturating_sub(2)..(row + 3).min(overlap) {
                for x in (0..current.width()).step_by(step_x) {
                    let previous_pixel = previous.get_pixel(x, y + shift).0;
                    let current_pixel = current.get_pixel(x, y).0;
                    difference += previous_pixel
                        .into_iter()
                        .zip(current_pixel)
                        .map(|(a, b)| u64::from(a.abs_diff(b)))
                        .sum::<u64>();
                }
            }
            (difference, row.abs_diff(center))
        })
        .unwrap_or(center)
}

fn normalize_screenshot_frame(frame: screenshots::image::RgbaImage) -> Result<RgbaImage, String> {
    let width = frame.width();
    let height = frame.height();
    RgbaImage::from_raw(width, height, frame.into_raw())
        .ok_or_else(|| "Captured frame had an invalid pixel buffer.".to_string())
}

#[derive(serde::Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ScrollingCapture {
    Cancelled,
    NoControlsSpace,
    WheelFilterUnavailable,
    Unaligned,
    Complete { path: String },
    Partial { path: String },
}

enum ScrollStep {
    Advanced(ScrollProgress),
    NoMovement,
    Unaligned,
}

#[derive(Default)]
struct ScrollProgress {
    frames: Vec<(RgbaImage, u32)>,
    settled: bool,
}

#[derive(Default)]
struct ScrollAnchor {
    sampling: RowSampling,
    rows_by_strip: [Vec<(u64, u32)>; 8],
}

impl ScrollAnchor {
    fn from_movement(previous: &RgbaImage, current: &RgbaImage, shift: u32) -> Self {
        let sampled = Self::matching_rows(previous, current, shift, RowSampling::Sampled);
        if current.width() < DENSE_ROW_MIN_WIDTH
            || sampled.rows_by_strip.iter().any(|rows| !rows.is_empty())
        {
            sampled
        } else {
            Self::matching_rows(previous, current, shift, RowSampling::Dense)
        }
    }

    fn matching_rows(
        previous: &RgbaImage,
        current: &RgbaImage,
        shift: u32,
        sampling: RowSampling,
    ) -> Self {
        let mut anchor = Self {
            sampling,
            ..Self::default()
        };
        for (strip, rows) in anchor.rows_by_strip.iter_mut().enumerate() {
            let left = strip as u32 * current.width() / 8;
            let right = (strip as u32 + 1) * current.width() / 8;
            let previous_rows = unique_row_pairs(previous, left, right, sampling);
            for (signature, y) in unique_row_pairs(current, left, right, sampling) {
                if let Some(y) = y {
                    if previous_rows.get(&signature) == Some(&Some(y + shift)) {
                        rows.push((signature, y));
                    }
                }
            }
            if rows.len() < 8 {
                rows.clear();
            }
        }
        anchor
    }

    fn is_stationary(&self, previous: &RgbaImage, current: &RgbaImage) -> bool {
        if previous == current {
            return true;
        }
        if previous.dimensions() != current.dimensions() {
            return false;
        }

        let mut tracked = 0;
        let mut matched = 0;
        for (strip, rows) in self.rows_by_strip.iter().enumerate() {
            if rows.is_empty() {
                continue;
            }
            let left = strip as u32 * current.width() / 8;
            let right = (strip as u32 + 1) * current.width() / 8;
            let current_rows = unique_row_pairs(current, left, right, self.sampling);
            tracked += rows.len();
            matched += rows
                .iter()
                .filter(|&&(signature, y)| current_rows.get(&signature) == Some(&Some(y)))
                .count();
        }
        if tracked == 0 {
            sampled_frame_difference(previous, current) <= 1.2
        } else {
            matched * 4 >= tracked * 3
        }
    }
}

fn sample_scroll_progress(
    previous: &RgbaImage,
    scroll_anchor: &mut ScrollAnchor,
    mut capture: impl FnMut(std::time::Duration) -> Result<RgbaImage, String>,
) -> Result<ScrollProgress, String> {
    let mut progress = ScrollProgress::default();
    let mut quiet_samples = 0;
    // Capture during the animation. The last frame may no longer overlap the
    // starting frame even though each pair of successive frames still does.
    for (index, delay) in [40, 60, 65, 75, 85, 100, 115, 135, 150, 150]
        .into_iter()
        .enumerate()
    {
        let current = capture(std::time::Duration::from_millis(delay))?;
        let anchor = progress.frames.last().map_or(previous, |(frame, _)| frame);
        if current != *anchor {
            let shift = match exact_scroll_offset(anchor, &current) {
                ExactScrollMatch::Offset(shift) => Some(shift),
                ExactScrollMatch::Ambiguous => None,
                ExactScrollMatch::Insufficient => detect_vertical_shift(anchor, &current),
            };
            if let Some(shift) = shift {
                *scroll_anchor = ScrollAnchor::from_movement(anchor, &current, shift);
                progress.frames.push((current, shift));
                quiet_samples = 0;
                continue;
            }
        }
        if scroll_anchor.is_stationary(anchor, &current) {
            quiet_samples += 1;
            if quiet_samples >= 3 && (!progress.frames.is_empty() || index >= 6) {
                progress.settled = true;
                break;
            }
        } else {
            quiet_samples = 0;
        }
    }
    Ok(progress)
}

fn capture_scroll_step(
    previous: &RgbaImage,
    scroll_anchor: &mut ScrollAnchor,
    delta: &mut i32,
    mut scroll: impl FnMut(i32) -> Result<(), String>,
    mut capture: impl FnMut(std::time::Duration) -> Result<RgbaImage, String>,
) -> Result<ScrollStep, String> {
    const MIN_WHEEL_DELTA: i32 = 2;
    const MAX_WHEEL_DELTA: i32 = 96;
    scroll(*delta)?;
    let mut progress = sample_scroll_progress(previous, scroll_anchor, &mut capture)?;
    // An unsettled frame can be replaced by a later one at the same viewport.
    // Sending another wheel event here could move beyond the last overlap.
    if !progress.settled {
        let anchor = progress.frames.last().map_or(previous, |(frame, _)| frame);
        let retry = sample_scroll_progress(anchor, scroll_anchor, &mut capture)?;
        progress.frames.extend(retry.frames);
        progress.settled = retry.settled;
    }
    if progress.frames.is_empty() {
        return Ok(if progress.settled {
            ScrollStep::NoMovement
        } else {
            ScrollStep::Unaligned
        });
    }

    let frame_height = u64::from(previous.height());
    let shift = progress
        .frames
        .iter()
        .map(|(_, shift)| u64::from(*shift))
        .sum::<u64>();
    if shift > frame_height / 3 || shift < frame_height / 8 {
        let wheel = delta.abs();
        let adjusted = (wheel as u64 * (frame_height / 5) / shift) as i32;
        *delta = -adjusted.clamp(MIN_WHEEL_DELTA, (wheel + 8).min(MAX_WHEEL_DELTA));
    }
    Ok(ScrollStep::Advanced(progress))
}

const MAX_STITCHED_PIXELS: u64 = 40_000_000;

pub struct AutomaticScrollCapture {
    pub target: crate::window_capture::ScrollTarget,
    pub session: Arc<CaptureSession>,
    pub bounds: crate::scroll_controls::Bounds,
}

enum ExactScrollMatch {
    Offset(u32),
    Ambiguous,
    Insufficient,
}

fn exact_scroll_offset(
    previous: &RgbaImage,
    current: &RgbaImage,
) -> ExactScrollMatch {
    match vote_for_scroll_offset(previous, current, RowSampling::Sampled) {
        ExactScrollMatch::Insufficient if current.width() >= DENSE_ROW_MIN_WIDTH => {
            // Thin text and borders can fall entirely between the sampled columns.
            vote_for_scroll_offset(previous, current, RowSampling::Dense)
        }
        result => result,
    }
}

fn vote_for_scroll_offset(
    previous: &RgbaImage,
    current: &RgbaImage,
    sampling: RowSampling,
) -> ExactScrollMatch {
    if previous.dimensions() != current.dimensions() {
        return ExactScrollMatch::Insufficient;
    }
    let (width, height) = current.dimensions();
    let max_shift = height * 9 / 10;
    let mut votes = vec![0_u32; max_shift as usize + 1];
    for strip in 0..8 {
        let left = strip * width / 8;
        let right = (strip + 1) * width / 8;
        let rows = unique_row_pairs(previous, left, right, sampling);
        for (signature, current_y) in unique_row_pairs(current, left, right, sampling) {
            if let (Some(&Some(previous_y)), Some(current_y)) = (rows.get(&signature), current_y) {
                if let Some(shift @ 1..) = previous_y.checked_sub(current_y) {
                    if let Some(count) = votes.get_mut(shift as usize) {
                        *count += 1;
                    }
                }
            }
        }
    }
    let Some((index, &count)) = votes.iter().enumerate().max_by_key(|&(_, count)| count) else {
        return ExactScrollMatch::Insufficient;
    };
    if count < 8 {
        return ExactScrollMatch::Insufficient;
    }
    if votes
        .iter()
        .enumerate()
        .any(|(other, &other_count)| index != other && other_count * 2 >= count)
    {
        return ExactScrollMatch::Ambiguous;
    }
    ExactScrollMatch::Offset(index as u32)
}

pub fn capture_scrolling_region(
    screen_id: u32,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    capture: AutomaticScrollCapture,
    captures_dir: std::path::PathBuf,
    preview: Option<PreviewPublisher>,
    on_stage: impl FnMut(CaptureStage),
) -> Result<ScrollingCapture, String> {
    let screen = Screen::all()
        .map_err(|error| error.to_string())?
        .into_iter()
        .find(|screen| screen.display_info.id == screen_id)
        .ok_or_else(|| format!("Display {} is no longer available.", screen_id))?;
    if width < 40 || height < 80 {
        return Err("The scrolling capture region is too small.".to_string());
    }
    if x < 0
        || y < 0
        || x as u32 + width > screen.display_info.width
        || y as u32 + height > screen.display_info.height
    {
        return Err("The scrolling capture region is outside the selected display.".to_string());
    }

    let first = normalize_screenshot_frame(
        screen
            .capture_area(x, y, width, height)
            .map_err(|error| format!("Initial scrolling frame failed: {}", error))?,
    )?;
    let capture_next_frame = || {
        normalize_screenshot_frame(
            screen
                .capture_area(x, y, width, height)
                .map_err(|error| format!("Scrolling frame capture failed: {error}"))?,
        )
    };
    capture_automatic_scroll(
        first,
        &captures_dir,
        preview,
        -(height.div_ceil(20).clamp(3, 32) as i32),
        &capture.session,
        || {
            crate::window_capture::pointer_position()
                .is_some_and(|pointer| capture.bounds.contains(pointer))
        },
        |delta| crate::window_capture::scroll_vertical(delta, &capture.target),
        || crate::window_capture::scroll_at_bottom(&capture.target),
        |delay| {
            std::thread::sleep(delay);
            capture_next_frame()
        },
        on_stage,
    )
}

fn capture_automatic_scroll(
    first: RgbaImage,
    captures_dir: &Path,
    mut preview: Option<PreviewPublisher>,
    mut delta: i32,
    session: &CaptureSession,
    mut pointer_inside: impl FnMut() -> bool,
    mut scroll: impl FnMut(i32) -> Result<(), String>,
    mut native_bottom: impl FnMut() -> bool,
    mut capture: impl FnMut(Duration) -> Result<RgbaImage, String>,
    mut on_stage: impl FnMut(CaptureStage),
) -> Result<ScrollingCapture, String> {
    const BOTTOM_CONFIRMATIONS: u32 = 5;
    let (width, first_height) = first.dimensions();
    let mut total_height = first_height;
    let mut previous = first.clone();
    let mut chunks = vec![first];
    let mut anchor = ScrollAnchor::default();
    let mut quiet_steps = 0;
    let mut stage = CaptureStage::Scrolling;
    loop {
        match session.request() {
            CaptureRequest::Cancel => return Ok(ScrollingCapture::Cancelled),
            CaptureRequest::Confirm => break,
            CaptureRequest::Pause if stage == CaptureStage::Scrolling => stage = CaptureStage::Paused,
            CaptureRequest::Scroll if stage == CaptureStage::Paused => {
                quiet_steps = 0;
                stage = CaptureStage::Scrolling;
            }
            _ => {}
        }

        if session.set_stage(stage) {
            if stage != CaptureStage::Scrolling {
                if let Some(preview) = preview.as_mut() {
                    preview.publish_final(&chunks, total_height);
                }
            }
            on_stage(stage);
        }
        if stage != CaptureStage::Scrolling {
            session.wait_for_scroll_or_finish();
            continue;
        }
        if let Some(preview) = preview.as_mut() {
            preview.publish(&chunks, total_height);
        }
        if !pointer_inside() {
            std::thread::sleep(Duration::from_millis(16));
            continue;
        }
        if session.request() != CaptureRequest::Scroll {
            continue;
        }
        match capture_scroll_step(
            &previous,
            &mut anchor,
            &mut delta,
            &mut scroll,
            &mut capture,
        ) {
            Ok(ScrollStep::NoMovement) => {
                quiet_steps += 1;
                if quiet_steps >= BOTTOM_CONFIRMATIONS || (quiet_steps >= 2 && native_bottom()) {
                    stage = CaptureStage::Bottom;
                }
            }
            Ok(ScrollStep::Advanced(progress)) => {
                quiet_steps = 0;
                for (current, shift) in progress.frames {
                    let next_height = total_height.saturating_add(shift);
                    if u64::from(width) * u64::from(next_height) > MAX_STITCHED_PIXELS {
                        log::info!("Automatic scrolling capture reached the image size limit");
                        stage = CaptureStage::Partial;
                        break;
                    }
                    append_scrolling_rows(&mut chunks, &previous, &current, shift);
                    total_height = next_height;
                    previous = current;
                }
                if !progress.settled {
                    stage = CaptureStage::Partial;
                }
            }
            Ok(ScrollStep::Unaligned)
                if total_height == first_height && session.request() == CaptureRequest::Scroll =>
            {
                log::warn!(
                    "Automatic scrolling capture could not align its first step ({}x{}, wheel delta {})",
                    width,
                    first_height,
                    delta
                );
                return Ok(ScrollingCapture::Unaligned);
            }
            Ok(ScrollStep::Unaligned) => stage = CaptureStage::Partial,
            Err(_) if session.request() != CaptureRequest::Scroll => continue,
            Err(error) if total_height > first_height => {
                log::warn!("Automatic scrolling capture interrupted: {error}");
                stage = CaptureStage::Partial;
            }
            Err(error) => return Err(error),
        }
    }
    let complete = stage != CaptureStage::Partial;
    log::info!("Automatic scrolling capture confirmed: {} additional rows, complete={complete}", total_height - first_height);
    save_scrolling_chunks(chunks, total_height, captures_dir, complete)
}

fn save_scrolling_chunks(
    chunks: Vec<RgbaImage>,
    total_height: u32,
    captures_dir: &Path,
    complete: bool,
) -> Result<ScrollingCapture, String> {
    let mut stitched = RgbaImage::new(chunks[0].width(), total_height);
    image::imageops::replace(&mut stitched, &chunks[0], 0, 0);
    let mut destination_y = chunks[0].height();

    for chunk in chunks.iter().skip(1) {
        image::imageops::replace(&mut stitched, chunk, 0, i64::from(destination_y));
        destination_y += chunk.height();
    }

    std::fs::create_dir_all(captures_dir).map_err(|error| error.to_string())?;
    let path = captures_dir.join(format!(
        "scroll_capture_{}.png",
        chrono::Local::now().format("%Y%m%d_%H%M%S_%f")
    ));
    stitched
        .save(&path)
        .map_err(|error| format!("Failed to save scrolling capture: {}", error))?;
    let path = path.to_string_lossy().into_owned();
    Ok(if complete {
        ScrollingCapture::Complete { path }
    } else {
        ScrollingCapture::Partial { path }
    })
}

#[cfg(test)]
mod scrolling_tests {
    use super::*;
    use crate::scroll_controls::CaptureAction;
    use image::Rgba;

    fn settled_frames(step: ScrollStep) -> Vec<(RgbaImage, u32)> {
        match step {
            ScrollStep::Advanced(progress) if progress.settled => progress.frames,
            _ => panic!("scroll should have advanced and settled"),
        }
    }

    fn patterned_frame(width: u32, height: u32, offset_y: u32) -> RgbaImage {
        RgbaImage::from_fn(width, height, |x, y| {
            let global_y = y + offset_y;
            let hash = x
                .wrapping_mul(73_856_093)
                .wrapping_add(global_y.wrapping_mul(19_349_663))
                .wrapping_add((x ^ global_y).wrapping_mul(83_492_791));
            Rgba([
                (hash & 0xff) as u8,
                ((hash >> 8) & 0xff) as u8,
                ((hash >> 16) & 0xff) as u8,
                255,
            ])
        })
    }

    fn patterned_frame_with_sticky_header(
        width: u32,
        height: u32,
        offset_y: u32,
        header_height: u32,
    ) -> RgbaImage {
        let mut frame = patterned_frame(width, height, offset_y);
        for y in 0..header_height {
            for x in 0..width {
                frame.put_pixel(x, y, Rgba([24, (x % 180) as u8, 210, 255]));
            }
        }
        frame
    }

    #[test]
    fn retries_capturing_an_unstable_viewport_without_retrying_the_wheel() {
        let previous = patterned_frame(320, 240, 0);
        let mut delta = -12;
        let mut calls = Vec::new();
        let mut sample = 0;
        let step = capture_scroll_step(
            &previous,
            &mut ScrollAnchor::default(),
            &mut delta,
            |wheel| {
                calls.push(wheel);
                Ok(())
            },
            |_| {
                sample += 1;
                Ok(if sample <= 10 {
                    RgbaImage::from_pixel(320, 240, Rgba([3, 7, 12, 255]))
                } else {
                    patterned_frame(320, 240, 60)
                })
            },
        )
        .unwrap();
        assert_eq!(settled_frames(step)[0].1, 60);
        assert_eq!(calls, [-12]);
    }

    #[test]
    fn automatic_capture_waits_through_a_loading_pause_and_copies_the_final_viewport() {
        let dir = tempfile::tempdir().unwrap();
        let step = std::cell::Cell::new(0);
        let session = CaptureSession::new(true, false);
        let result = capture_automatic_scroll(
            patterned_frame(320, 240, 0),
            dir.path(),
            None,
            -12,
            &session,
            || true,
            |delta| {
                assert!(delta < 0);
                step.set(step.get() + 1);
                Ok(())
            },
            || false,
            |_| {
                Ok(patterned_frame(
                    320,
                    240,
                    match step.get() {
                        1..=3 => 60,
                        4..=5 => 120,
                        _ => 163,
                    },
                ))
            },
            |stage| {
                assert!(stage == CaptureStage::Bottom);
                assert!(!session.act(CaptureAction::Resume));
                assert!(session.act(CaptureAction::Confirm));
            },
        )
        .unwrap();
        let ScrollingCapture::Complete { path } = result else {
            panic!("the final viewport should be captured");
        };
        assert!(image::open(path).unwrap().to_rgba8() == patterned_frame(320, 403, 0));
        assert_eq!(step.get(), 11);
    }

    #[test]
    fn automatic_capture_pauses_outside_the_crop_and_resumes_the_same_stitch() {
        let dir = tempfile::tempdir().unwrap();
        let checks = std::cell::Cell::new(0);
        let wheels = std::cell::Cell::new(0);
        let session = CaptureSession::new(true, false);
        let result = capture_automatic_scroll(
            patterned_frame(320, 240, 0),
            dir.path(),
            None,
            -12,
            &session,
            || {
                checks.set(checks.get() + 1);
                matches!(checks.get(), 3 | 6)
            },
            |_| {
                wheels.set(wheels.get() + 1);
                assert_eq!(checks.get(), wheels.get() * 3);
                if wheels.get() == 2 {
                    assert!(session.act(CaptureAction::Confirm));
                }
                Ok(())
            },
            || false,
            |_| Ok(patterned_frame(320, 240, 60 * wheels.get())),
            |_| { session.act(CaptureAction::Confirm); },
        )
        .unwrap();
        let ScrollingCapture::Complete { path } = result else {
            panic!("both scroll steps should be retained");
        };
        assert_eq!(wheels.get(), 2);
        assert!(image::open(path).unwrap().to_rgba8() == patterned_frame(320, 360, 0));
    }

    #[test]
    fn resuming_after_stop_appends_to_the_same_long_image_until_confirmation() {
        let dir = tempfile::tempdir().unwrap();
        let session = CaptureSession::new(true, false);
        let wheels = std::cell::Cell::new(0);
        let mut changes = Vec::new();
        let result = capture_automatic_scroll(
            patterned_frame(320, 240, 0),
            dir.path(),
            None,
            -12,
            &session,
            || true,
            |_| {
                wheels.set(wheels.get() + 1);
                assert!(session.act(CaptureAction::Stop));
                Ok(())
            },
            || false,
            |_| Ok(patterned_frame(320, 240, 60 * wheels.get())),
            |stage| {
                changes.push(stage);
                assert_eq!(dir.path().read_dir().unwrap().count(), 0);
                if stage == CaptureStage::Paused {
                    assert!(session.act(if wheels.get() == 1 {
                        CaptureAction::Resume
                    } else {
                        CaptureAction::Confirm
                    }));
                }
            },
        )
        .unwrap();
        let ScrollingCapture::Complete { path } = result else {
            panic!("confirm should preserve both verified scroll steps");
        };
        assert!(changes == [CaptureStage::Paused, CaptureStage::Scrolling, CaptureStage::Paused]);
        assert_eq!(wheels.get(), 2);
        assert!(image::open(path).unwrap().to_rgba8() == patterned_frame(320, 360, 0));
    }

    #[test]
    fn stopping_before_the_pointer_enters_keeps_only_the_initial_crop() {
        let dir = tempfile::tempdir().unwrap();
        let session = CaptureSession::new(true, false);
        let result = capture_automatic_scroll(
            patterned_frame(320, 240, 0),
            dir.path(),
            None,
            -12,
            &session,
            || {
                assert!(session.act(CaptureAction::Stop));
                false
            },
            |_| panic!("must not scroll outside the selection"),
            || false,
            |_| panic!("must not take a second frame outside the selection"),
            |stage| {
                assert!(stage == CaptureStage::Paused);
                assert!(session.act(CaptureAction::Confirm));
            },
        )
        .unwrap();
        let ScrollingCapture::Complete { path } = result else {
            panic!("the starting crop should be available for confirmation");
        };
        assert!(image::open(path).unwrap().to_rgba8() == patterned_frame(320, 240, 0));
    }

    #[test]
    fn cancelling_review_never_writes_a_capture_file() {
        let dir = tempfile::tempdir().unwrap();
        let session = CaptureSession::new(true, false);
        assert!(session.act(CaptureAction::Stop));
        let result = capture_automatic_scroll(
            patterned_frame(320, 240, 0),
            dir.path(),
            None,
            -12,
            &session,
            || panic!("the capture is already stopped"),
            |_| panic!("the capture is already stopped"),
            || false,
            |_| panic!("the capture is already stopped"),
            |stage| {
                assert!(stage == CaptureStage::Paused);
                assert!(session.act(CaptureAction::Cancel));
            },
        )
        .unwrap();
        assert!(matches!(result, ScrollingCapture::Cancelled));
        assert_eq!(dir.path().read_dir().unwrap().count(), 0);
    }

    #[test]
    fn finishing_automatic_capture_adds_no_more_wheel_events() {
        let dir = tempfile::tempdir().unwrap();
        let session = CaptureSession::new(true, false);
        let result = capture_automatic_scroll(
            patterned_frame(320, 240, 0),
            dir.path(),
            None,
            -12,
            &session,
            || true,
            |_| {
                assert!(session.act(CaptureAction::Confirm));
                Ok(())
            },
            || false,
            |_| Ok(patterned_frame(320, 240, 60)),
            |_| panic!("confirmation should finish without waiting for another review stage"),
        )
        .unwrap();
        let ScrollingCapture::Complete { path } = result else {
            panic!("the finish request should return the verified image");
        };
        assert!(image::open(path).unwrap().to_rgba8() == patterned_frame(320, 300, 0));
    }

    #[test]
    fn automatic_capture_keeps_the_verified_prefix_when_the_next_viewport_cannot_align() {
        let dir = tempfile::tempdir().unwrap();
        let step = std::cell::Cell::new(0);
        let session = CaptureSession::new(true, false);
        let result = capture_automatic_scroll(
            patterned_frame(320, 240, 0),
            dir.path(),
            None,
            -12,
            &session,
            || true,
            |delta| {
                assert!(delta < 0);
                step.set(step.get() + 1);
                Ok(())
            },
            || panic!("an unverified frame must never be treated as the bottom"),
            |_| {
                Ok(if step.get() == 1 {
                    patterned_frame(320, 240, 60)
                } else {
                    RgbaImage::from_pixel(320, 240, Rgba([3, 7, 12, 255]))
                })
            },
            |stage| {
                assert!(stage == CaptureStage::Partial);
                assert!(!session.act(CaptureAction::Resume));
                assert!(session.act(CaptureAction::Confirm));
            },
        )
        .unwrap();
        let ScrollingCapture::Partial { path } = result else {
            panic!("an unverifiable viewport is a partial capture");
        };
        assert!(image::open(path).unwrap().to_rgba8() == patterned_frame(320, 300, 0));
        assert_eq!(step.get(), 2);
    }

    #[test]
    fn calibrates_the_next_wheel_event_after_a_large_but_aligned_scroll() {
        let previous = patterned_frame(320, 572, 0);
        let current = patterned_frame(320, 572, 500);
        let mut delta = -96;
        let step = capture_scroll_step(
            &previous,
            &mut ScrollAnchor::default(),
            &mut delta,
            |_| Ok(()),
            |_| Ok(current.clone()),
        )
        .unwrap();

        assert_eq!(settled_frames(step)[0].1, 500);
        assert_eq!(delta, -21);
    }

    #[test]
    fn preserves_intermediate_rows_when_an_animated_scroll_exceeds_the_selection() {
        let (width, height) = (320, 440);
        let first = patterned_frame(width, height, 0);
        let mut elapsed_ms = 0;
        let mut delta = -16;
        let step = capture_scroll_step(
            &first,
            &mut ScrollAnchor::default(),
            &mut delta,
            |_| Ok(()),
            |delay| {
                elapsed_ms += delay.as_millis();
                let offset = match elapsed_ms {
                    ..=60 => 90,
                    ..=140 => 260,
                    ..=215 => 420,
                    _ => 620,
                };
                Ok(patterned_frame(width, height, offset))
            },
        )
        .unwrap();

        let mut chunks = vec![first.clone()];
        let mut previous = first;
        for (current, shift) in settled_frames(step) {
            append_scrolling_rows(&mut chunks, &previous, &current, shift);
            previous = current;
        }
        let pixels: Vec<_> = chunks.into_iter().flat_map(RgbaImage::into_raw).collect();
        let expected = patterned_frame(width, height + 620, 0);
        assert_eq!(pixels.len(), expected.as_raw().len());
        assert!(
            pixels == expected.into_raw(),
            "the stitched rows must match the source"
        );
    }

    #[test]
    fn settles_when_the_scrolling_pane_stops_while_the_preview_keeps_changing() {
        let frame = |offset, preview_tick| {
            let content = patterned_frame(320, 440, offset);
            let preview = patterned_frame(320, 440, preview_tick);
            RgbaImage::from_fn(320, 440, |x, y| match x {
                16..120 => *content.get_pixel(x, y),
                120.. => *preview.get_pixel(x, y),
                _ => Rgba([230, 230, 230, 255]),
            })
        };
        let first = frame(0, 2000);
        let mut sample = 0;
        let mut anchor = ScrollAnchor::default();
        let progress = sample_scroll_progress(&first, &mut anchor, |_| {
            sample += 1;
            Ok(frame((sample * 50).min(100), 2000 - sample * 95))
        })
        .unwrap();

        assert_eq!(
            progress.frames.iter().map(|(_, shift)| *shift).sum::<u32>(),
            100
        );
        assert!(
            progress.settled,
            "only the pane that actually scrolled needs to settle"
        );
        let (last, _) = progress.frames.last().unwrap();
        assert!(anchor.is_stationary(last, &frame(100, 50)));
        assert!(!anchor.is_stationary(last, &frame(101, 50)));
    }

    #[test]
    fn automatic_capture_uses_distinct_rows_in_a_mostly_blank_conversation() {
        let (width, height) = (1618, 1100);
        let mut document = RgbaImage::from_pixel(width, height, Rgba([255; 4]));
        let pattern = patterned_frame(width, height, 0);
        for (index, y) in [
            52, 82, 208, 232, 402, 429, 531, 568, 693, 714, 840, 862, 1012,
        ]
        .into_iter()
        .enumerate()
        {
            let x = 172 + ((index * 37) % 90) as u32;
            let line_width = 350 + ((index * 147) % 460) as u32;
            for dy in 0..13 {
                for dx in 0..line_width {
                    document.put_pixel(x + dx, y + dy, *pattern.get_pixel(x + dx, y + dy));
                }
            }
        }
        let first = document.view(0, 0, width, 512).to_image();
        let mut offsets = [42, 92, 175, 260, 400, 500, 588].into_iter();
        let offset = std::cell::Cell::new(0);
        let dir = tempfile::tempdir().unwrap();
        let session = CaptureSession::new(true, false);
        let result = capture_automatic_scroll(
            first,
            dir.path(),
            None,
            -20,
            &session,
            || true,
            |_| {
                if let Some(next) = offsets.next() {
                    offset.set(next);
                }
                Ok(())
            },
            || offset.get() == 588,
            |_| Ok(document.view(0, offset.get(), width, 512).to_image()),
            |stage| {
                assert!(stage == CaptureStage::Bottom);
                assert!(session.act(CaptureAction::Confirm));
            },
        )
        .unwrap();
        let ScrollingCapture::Complete { path } = result else {
            panic!("blank margins should not obscure matching content");
        };
        assert!(image::open(path).unwrap().to_rgba8() == document);
    }

    #[test]
    fn overlap_seams_do_not_repeat_a_floating_button_over_the_page() {
        let frame = |offset| {
            let mut image = patterned_frame(320, 280, offset);
            for y in 222..250 {
                for x in 149..171 {
                    image.put_pixel(x, y, Rgba([0, 0, 0, 0]));
                }
            }
            image
        };
        let first = frame(0);
        let mut chunks = vec![first.clone()];
        append_scrolling_rows(&mut chunks, &first, &frame(42), 42);
        append_scrolling_rows(&mut chunks, &frame(42), &frame(108), 66);
        let pixels: Vec<_> = chunks.into_iter().flat_map(RgbaImage::into_raw).collect();
        let actual = RgbaImage::from_raw(320, 388, pixels).unwrap();
        assert!(actual
            .view(0, 0, 320, 330)
            .pixels()
            .all(|(_, _, pixel)| pixel.0[3] == 255));
        assert_eq!(
            actual.pixels().filter(|pixel| pixel.0[3] == 0).count(),
            22 * 28
        );
    }

    #[test]
    fn detects_exact_vertical_scroll_shift() {
        let previous = patterned_frame(320, 240, 0);
        let current = patterned_frame(320, 240, 96);

        assert_eq!(detect_vertical_shift(&previous, &current), Some(96));
    }

    #[test]
    fn detects_a_short_last_scroll_without_repeating_rows() {
        let previous = patterned_frame(320, 240, 0);
        let current = patterned_frame(320, 240, 3);
        assert_eq!(detect_vertical_shift(&previous, &current), Some(3));
    }

    #[test]
    fn aligns_sparse_content_without_averaging_away_the_moving_details() {
        let frame = |offset: u32| {
            RgbaImage::from_fn(320, 240, |x, y| {
                let y = y + offset;
                let dark = (64..80).contains(&x)
                    && [(77, 2), (113, 3), (145, 2), (188, 4), (207, 2)]
                        .iter()
                        .any(|&(row, height)| (row..row + height).contains(&y));
                let color = if dark { 30 } else { 245 };
                Rgba([color, color, color, 255])
            })
        };
        assert_eq!(detect_vertical_shift(&frame(0), &frame(53)), Some(53));
    }

    #[test]
    fn aligns_sparse_content_between_sampling_columns_beside_a_changing_panel() {
        let patterned = patterned_frame(5, 287, 0);
        let frame = |offset, panel_tone| {
            RgbaImage::from_fn(768, 240, |x, y| {
                if x >= 576 {
                    Rgba([panel_tone, panel_tone, panel_tone, 255])
                } else if matches!(x, 101 | 103 | 105) {
                    *patterned.get_pixel(x - 101, y + offset)
                } else {
                    Rgba([245, 245, 245, 255])
                }
            })
        };
        let first = frame(0, 20);
        let mut tone = 160;
        let mut delta = -12;
        let step = capture_scroll_step(
            &first,
            &mut ScrollAnchor::default(),
            &mut delta,
            |_| Ok(()),
            |_| {
                tone = if tone == 160 { 60 } else { 160 };
                Ok(frame(47, tone))
            },
        )
        .unwrap();
        let (current, shift) = settled_frames(step).pop().unwrap();
        assert_eq!(shift, 47);
        let mut chunks = vec![first.clone()];
        append_scrolling_rows(&mut chunks, &first, &current, shift);
        let pixels = chunks.into_iter().flat_map(RgbaImage::into_raw).collect();
        let stitched = RgbaImage::from_raw(768, 287, pixels).unwrap();
        assert_eq!(
            stitched.view(101, 0, 5, 287).to_image(),
            RgbaImage::from_fn(5, 287, |x, y| {
                if x % 2 == 0 {
                    *patterned.get_pixel(x, y)
                } else {
                    Rgba([245, 245, 245, 255])
                }
            }),
        );
    }

    #[test]
    fn stitches_a_scrolling_pane_beside_an_animating_preview() {
        let frame = |offset, preview_tick| {
            let preview = patterned_frame(320, 240, preview_tick);
            let content = patterned_frame(320, 240, offset);
            RgbaImage::from_fn(320, 240, |x, y| match x {
                16..80 => *content.get_pixel(x, y),
                80.. => *preview.get_pixel(x, y),
                _ => Rgba([230, 230, 230, 255]),
            })
        };
        let first = frame(0, 1000);
        let mut chunks = vec![first.clone()];
        let mut delta = -53;
        let step = capture_scroll_step(
            &first,
            &mut ScrollAnchor::default(),
            &mut delta,
            |_| Ok(()),
            |_| Ok(frame(53, 905)),
        )
        .unwrap();
        let (current, shift) = settled_frames(step).pop().unwrap();
        assert_eq!(shift, 53);
        append_scrolling_rows(&mut chunks, &first, &current, shift);

        let pixels: Vec<_> = chunks.into_iter().flat_map(RgbaImage::into_raw).collect();
        let stitched = RgbaImage::from_raw(320, 293, pixels).unwrap();
        assert_eq!(
            stitched.view(16, 0, 64, 293).to_image(),
            patterned_frame(320, 293, 0).view(16, 0, 64, 293).to_image()
        );
    }

    #[test]
    fn does_not_stitch_two_panes_scrolling_at_different_speeds() {
        let previous = patterned_frame(320, 240, 0);
        let slower = patterned_frame(320, 240, 38);
        let faster = patterned_frame(320, 240, 93);
        let current = RgbaImage::from_fn(320, 240, |x, y| {
            *if x < 160 { &slower } else { &faster }.get_pixel(x, y)
        });
        assert_eq!(detect_vertical_shift(&previous, &current), None);
    }

    #[test]
    fn rejects_multiple_equally_plausible_scroll_offsets() {
        let frame = |offset: u32| {
            RgbaImage::from_fn(320, 240, |x, y| {
                let tone = (((y + offset) % 32) * 7) as u8;
                Rgba([tone, (x % 251) as u8, tone, 255])
            })
        };
        assert_eq!(detect_vertical_shift(&frame(0), &frame(17)), None);
    }

    #[test]
    fn stitches_the_page_without_repeating_a_fixed_footer() {
        let (width, height, footer_height) = (320, 240, 32);
        let frame = |offset| {
            let mut image = patterned_frame(width, height, offset);
            for y in height - footer_height..height {
                for x in 0..width {
                    image.put_pixel(x, y, Rgba([12, (x % 70) as u8, 11, 255]));
                }
            }
            image
        };
        let mut previous = frame(0);
        let mut chunks = vec![previous.clone()];
        for (offset, shift) in [(97, 97), (176, 79), (181, 5), (182, 1)] {
            let current = frame(offset);
            assert_eq!(detect_vertical_shift(&previous, &current), Some(shift));
            append_scrolling_rows(&mut chunks, &previous, &current, shift);
            previous = current;
        }
        let expected_height = height + 182;
        let pixels: Vec<_> = chunks.into_iter().flat_map(RgbaImage::into_raw).collect();
        let stitched = RgbaImage::from_raw(width, expected_height, pixels).unwrap();
        let content_height = expected_height - footer_height;
        assert_eq!(
            stitched.view(0, 0, width, content_height).to_image(),
            patterned_frame(width, content_height, 0),
        );
        assert_eq!(
            stitched
                .view(0, content_height, width, footer_height)
                .to_image(),
            previous
                .view(0, height - footer_height, width, footer_height)
                .to_image(),
        );
    }

    #[test]
    fn identifies_unchanged_scrolling_frames() {
        let frame = patterned_frame(320, 240, 40);

        assert_eq!(sampled_frame_difference(&frame, &frame), 0.0);
    }

    #[test]
    fn ignores_a_fixed_header_when_detecting_scroll_shift() {
        let previous = patterned_frame_with_sticky_header(320, 240, 0, 48);
        let current = patterned_frame_with_sticky_header(320, 240, 96, 48);

        assert_eq!(detect_vertical_shift(&previous, &current), Some(96));
    }

    #[test]
    fn rejects_unrelated_frames_as_an_overlap() {
        let previous = patterned_frame(320, 240, 0);
        let unrelated = patterned_frame(320, 240, 10_000);

        assert_eq!(detect_vertical_shift(&previous, &unrelated), None);
    }
}

#[cfg(target_os = "macos")]
pub fn set_window_level_above_menubar<R: Runtime>(window: &tauri::WebviewWindow<R>) {
    use objc2::rc::Retained;
    use objc2_app_kit::{NSScreenSaverWindowLevel, NSWindow, NSWindowCollectionBehavior};

    if let Ok(ns_window) = window.ns_window() {
        let ns_window_ptr = ns_window as *mut NSWindow;
        unsafe {
            let ns_window: Retained<NSWindow> = Retained::retain(ns_window_ptr).unwrap();
            // Set to screen saver level (highest, covers everything)
            ns_window.setLevel(NSScreenSaverWindowLevel);
            // Allow window to span across all spaces and fullscreen
            ns_window.setCollectionBehavior(
                NSWindowCollectionBehavior::CanJoinAllSpaces
                    | NSWindowCollectionBehavior::FullScreenAuxiliary
                    | NSWindowCollectionBehavior::IgnoresCycle,
            );
        }
    }
}

#[cfg(target_os = "macos")]
const FROZEN_PREVIEW_TAG: isize = 840_271;

#[cfg(target_os = "macos")]
objc2::define_class!(
    #[unsafe(super(objc2_app_kit::NSImageView))]
    #[thread_kind = objc2::MainThreadOnly]
    struct CapturePreviewImageView;

    impl CapturePreviewImageView {
        #[unsafe(method(hitTest:))]
        fn hit_test(&self, _point: objc2_foundation::NSPoint) -> *mut objc2_app_kit::NSView {
            std::ptr::null_mut()
        }
    }
);

#[cfg(target_os = "macos")]
pub(crate) fn install_frozen_preview(
    window: &objc2_app_kit::NSWindow,
    width: u32,
    height: u32,
    rgba: &[u8],
) -> Option<()> {
    use objc2::{rc::Retained, AnyThread, MainThreadOnly};
    use objc2_app_kit::{
        NSAutoresizingMaskOptions, NSBitmapFormat, NSBitmapImageRep, NSCalibratedRGBColorSpace,
        NSColorSpace, NSImage, NSImageScaling, NSWindowOrderingMode,
    };

    let row_bytes = (width as usize).checked_mul(4)?;
    if width == 0 || height == 0 || row_bytes.checked_mul(height as usize)? != rgba.len() {
        return None;
    }
    let content = window.contentView()?;
    let bitmap = unsafe {
        NSBitmapImageRep::initWithBitmapDataPlanes_pixelsWide_pixelsHigh_bitsPerSample_samplesPerPixel_hasAlpha_isPlanar_colorSpaceName_bitmapFormat_bytesPerRow_bitsPerPixel(
            NSBitmapImageRep::alloc(),
            std::ptr::null_mut(),
            width as isize,
            height as isize,
            8,
            4,
            true,
            false,
            NSCalibratedRGBColorSpace,
            NSBitmapFormat::AlphaNonpremultiplied,
            row_bytes as isize,
            32,
        )?
    };
    let pixels = bitmap.bitmapData();
    if pixels.is_null() || bitmap.bytesPerRow() != row_bytes as isize {
        return None;
    }
    // A nil planes argument allocates storage owned by the bitmap representation.
    unsafe { std::ptr::copy_nonoverlapping(rgba.as_ptr(), pixels, rgba.len()) };
    let bitmap = bitmap
        .bitmapImageRepByRetaggingWithColorSpace(&NSColorSpace::sRGBColorSpace())
        .unwrap_or(bitmap);
    let bounds = content.bounds();
    let image = NSImage::initWithSize(NSImage::alloc(), bounds.size);
    image.addRepresentation(&bitmap);
    let preview: Retained<CapturePreviewImageView> = unsafe {
        objc2::msg_send![CapturePreviewImageView::alloc(window.mtm()), initWithFrame: bounds]
    };
    preview.setTag(FROZEN_PREVIEW_TAG);
    preview.setImageScaling(NSImageScaling::ScaleAxesIndependently);
    preview.setAutoresizingMask(
        NSAutoresizingMaskOptions::ViewWidthSizable | NSAutoresizingMaskOptions::ViewHeightSizable,
    );
    preview.setImage(Some(&image));
    remove_frozen_preview(window);
    content.addSubview_positioned_relativeTo(&preview, NSWindowOrderingMode::Above, None);
    content.displayIfNeeded();
    Some(())
}

#[cfg(target_os = "macos")]
pub(crate) fn frozen_preview(window: &objc2_app_kit::NSWindow) -> Option<objc2::rc::Retained<objc2_app_kit::NSView>> {
    window
        .contentView()
        .and_then(|content| content.viewWithTag(FROZEN_PREVIEW_TAG))
}

#[cfg(target_os = "macos")]
pub(crate) fn remove_frozen_preview(window: &objc2_app_kit::NSWindow) {
    if let Some(preview) = frozen_preview(window) {
        preview.removeFromSuperview();
    }
}

#[cfg(target_os = "macos")]
pub fn make_window_transparent<R: Runtime>(window: &tauri::WebviewWindow<R>) {
    use objc2::rc::Retained;
    use objc2_app_kit::{NSColor, NSWindow, NSWindowAnimationBehavior};

    if let Ok(ns_window) = window.ns_window() {
        let ns_window_ptr = ns_window as *mut NSWindow;
        unsafe {
            let ns_window: Retained<NSWindow> = Retained::retain(ns_window_ptr).unwrap();
            // The frozen frame must line up with the live desktop from the first frame.
            ns_window.setAnimationBehavior(NSWindowAnimationBehavior::None);
            ns_window.setOpaque(false);
            ns_window.setBackgroundColor(Some(&NSColor::clearColor()));
        }
    }
}

#[cfg(not(target_os = "macos"))]
pub fn make_window_transparent<R: Runtime>(_window: &tauri::WebviewWindow<R>) {}

#[cfg(not(target_os = "macos"))]
pub fn set_window_level_above_menubar<R: Runtime>(_window: &tauri::WebviewWindow<R>) {
    // Windows/Linux implementation if needed
}
