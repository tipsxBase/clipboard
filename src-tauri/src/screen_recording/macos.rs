use std::{
    ffi::CStr,
    fs,
    path::{Path, PathBuf},
    sync::{
        mpsc::{self, Receiver, RecvTimeoutError, Sender, TryRecvError},
        OnceLock,
    },
    time::{Duration, Instant},
};

use block2::RcBlock;
use objc2::{
    define_class,
    encode::{Encode, Encoding},
    extern_protocol, msg_send,
    rc::{autoreleasepool, Allocated, Retained},
    runtime::{AnyClass, AnyObject, NSObject, NSObjectProtocol},
    AnyThread, DefinedClass,
};
use objc2_foundation::{
    NSArray, NSDictionary, NSError, NSNumber, NSPoint, NSRect, NSSize, NSString, NSURL,
};

use super::{CaptureRegion, RecordingAction, RecordingAudio, RecordingUpdate};

const CALLBACK_TIMEOUT: Duration = Duration::from_secs(15);
const STOP_POLL_INTERVAL: Duration = Duration::from_millis(100);
const EXPORT_POLL_INTERVAL: Duration = Duration::from_secs(5);
const EXPORT_STALL_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Clone, Copy)]
#[repr(C)]
struct CMTime {
    value: i64,
    timescale: i32,
    flags: u32,
    epoch: i64,
}

impl CMTime {
    const ZERO: Self = Self {
        value: 0,
        timescale: 1,
        flags: 1,
        epoch: 0,
    };
}

#[derive(Clone, Copy)]
#[repr(C)]
struct CMTimeRange {
    start: CMTime,
    duration: CMTime,
}

#[link(name = "CoreMedia", kind = "framework")]
extern "C" {
    fn CMTimeAdd(left: CMTime, right: CMTime) -> CMTime;
    fn CMTimeSubtract(left: CMTime, right: CMTime) -> CMTime;
    fn CMTimeRangeGetIntersection(left: CMTimeRange, right: CMTimeRange) -> CMTimeRange;
}

// CoreMedia/CMTimeRange.h declares an anonymous C struct containing two CMTimes.
unsafe impl Encode for CMTimeRange {
    const ENCODING: Encoding = Encoding::Struct("?", &[CMTime::ENCODING, CMTime::ENCODING]);
}

// The ABI layout and encoding match CMTime from CoreMedia/CMTime.h.
unsafe impl Encode for CMTime {
    const ENCODING: Encoding = Encoding::Struct(
        "?",
        &[i64::ENCODING, i32::ENCODING, u32::ENCODING, i64::ENCODING],
    );
}

enum RecordingEvent {
    Started,
    Finished,
    RecordingFailed(String),
    CaptureFailed(String),
    CaptureStopped(Result<(), String>),
}

extern_protocol!(
    unsafe trait SCRecordingOutputDelegate: NSObjectProtocol {
        #[optional]
        #[unsafe(method(recordingOutputDidStartRecording:))]
        fn recording_started(&self, output: &AnyObject);

        #[optional]
        #[unsafe(method(recordingOutputDidFinishRecording:))]
        fn recording_finished(&self, output: &AnyObject);

        #[optional]
        #[unsafe(method(recordingOutput:didFailWithError:))]
        fn recording_failed(&self, output: &AnyObject, error: &NSError);
    }
);

extern_protocol!(
    unsafe trait SCStreamDelegate: NSObjectProtocol {
        #[optional]
        #[unsafe(method(stream:didStopWithError:))]
        fn stream_failed(&self, stream: &AnyObject, error: &NSError);
    }
);

define_class!(
    #[unsafe(super = NSObject)]
    #[name = "ClipoScreenRecordingDelegate"]
    #[ivars = Sender<RecordingEvent>]
    struct RecordingDelegate;

    unsafe impl NSObjectProtocol for RecordingDelegate {}

    unsafe impl SCRecordingOutputDelegate for RecordingDelegate {
        #[unsafe(method(recordingOutputDidStartRecording:))]
        fn recording_started(&self, _output: &AnyObject) {
            let _ = self.ivars().send(RecordingEvent::Started);
        }

        #[unsafe(method(recordingOutputDidFinishRecording:))]
        fn recording_finished(&self, _output: &AnyObject) {
            let _ = self.ivars().send(RecordingEvent::Finished);
        }

        #[unsafe(method(recordingOutput:didFailWithError:))]
        fn recording_failed(&self, _output: &AnyObject, error: &NSError) {
            let _ = self.ivars().send(RecordingEvent::RecordingFailed(format!(
                "Screen recording failed: {}",
                error.localizedDescription()
            )));
        }
    }

    unsafe impl SCStreamDelegate for RecordingDelegate {
        #[unsafe(method(stream:didStopWithError:))]
        fn stream_failed(&self, _stream: &AnyObject, error: &NSError) {
            let _ = self.ivars().send(RecordingEvent::CaptureFailed(format!(
                "Screen capture stopped unexpectedly: {}",
                error.localizedDescription()
            )));
        }
    }
);

pub(super) fn available() -> bool {
    // Keep the framework loaded for process lifetime: the runtime owns class/protocol registrations.
    static LOADED: OnceLock<bool> = OnceLock::new();
    *LOADED.get_or_init(|| {
        let loaded = unsafe {
            libc::dlopen(
                c"/System/Library/Frameworks/ScreenCaptureKit.framework/ScreenCaptureKit".as_ptr(),
                libc::RTLD_LAZY | libc::RTLD_LOCAL,
            )
        };
        !loaded.is_null() && AnyClass::get(c"SCRecordingOutput").is_some()
    })
}

pub(super) fn record(
    region: CaptureRegion,
    audio: RecordingAudio,
    path: &Path,
    actions: Receiver<RecordingAction>,
    wait_to_start: impl FnMut() -> Option<CaptureRegion>,
    update: impl Fn(RecordingUpdate),
) -> Result<(), String> {
    if !available() {
        return Err("Screen recording requires macOS 15 or later.".into());
    }
    autoreleasepool(|_| record_in_pool(region, audio, path, actions, wait_to_start, update))
}

// SCShareableContent is a read-only snapshot. Only move its retained ownership from
// the completion callback to the recording worker. All inspection happens on the worker.
struct ShareableContent(Retained<AnyObject>);
unsafe impl Send for ShareableContent {}

fn shareable_content(include_hidden: bool) -> Result<ShareableContent, String> {
    let class = screen_capture_class(c"SCShareableContent")?;
    let (sender, receiver) = mpsc::channel();
    let completion = RcBlock::new(move |content: *mut AnyObject, error: *mut NSError| {
        let result = unsafe {
            if let Some(error) = error.as_ref() {
                Err(format!(
                    "Could not access screen content: {}",
                    error.localizedDescription()
                ))
            } else {
                Retained::retain(content)
                    .map(ShareableContent)
                    .ok_or_else(|| "macOS returned no shareable screen content.".into())
            }
        };
        let _ = sender.send(result);
    });
    unsafe {
        if include_hidden {
            let _: () = msg_send![
                class,
                getShareableContentExcludingDesktopWindows: false,
                onScreenWindowsOnly: false,
                completionHandler: &*completion
            ];
        } else {
            let _: () = msg_send![class, getShareableContentWithCompletionHandler: &*completion];
        }
    }
    receiver
        .recv_timeout(CALLBACK_TIMEOUT)
        .map_err(|_| "Timed out while requesting shareable screen content.".to_string())?
}

fn screen_capture_class(name: &CStr) -> Result<&'static AnyClass, String> {
    AnyClass::get(name).ok_or_else(|| {
        format!(
            "ScreenCaptureKit could not load {}.",
            name.to_string_lossy()
        )
    })
}

fn source_rect(region: &CaptureRegion) -> NSRect {
    NSRect::new(
        NSPoint::new(
            f64::from(region.x) / region.scale,
            f64::from(region.y) / region.scale,
        ),
        NSSize::new(
            f64::from(region.width) / region.scale,
            f64::from(region.height) / region.scale,
        ),
    )
}

fn stream_configuration(
    region: &CaptureRegion,
    audio: RecordingAudio,
) -> Result<Retained<AnyObject>, String> {
    let class = screen_capture_class(c"SCStreamConfiguration")?;
    unsafe {
        let configuration: Retained<AnyObject> = msg_send![class, new];
        let _: () = msg_send![&*configuration, setSourceRect: source_rect(region)];
        let _: () = msg_send![&*configuration, setWidth: region.width as usize];
        let _: () = msg_send![&*configuration, setHeight: region.height as usize];
        let _: () = msg_send![&*configuration, setMinimumFrameInterval: CMTime {
            value: 1,
            timescale: 30,
            flags: 1, // kCMTimeFlags_Valid
            epoch: 0,
        }];
        let _: () = msg_send![&*configuration, setCapturesAudio: audio.system];
        let _: () = msg_send![&*configuration, setCaptureMicrophone: audio.microphone];
        Ok(configuration)
    }
}

fn record_in_pool(
    region: CaptureRegion,
    audio: RecordingAudio,
    path: &Path,
    actions: Receiver<RecordingAction>,
    mut wait_to_start: impl FnMut() -> Option<CaptureRegion>,
    update: impl Fn(RecordingUpdate),
) -> Result<(), String> {
    let configuration = stream_configuration(&region, audio);
    let prepared_filter = if region.control_window_id.is_some() {
        let ShareableContent(content) = shareable_content(true)?;
        content_filter(&region, &content)?
    } else {
        None
    };
    // ScreenCaptureKit can omit the controls while their window is hidden.
    let mut filter_region = region;
    let mut filter = match prepared_filter {
        Some(filter) => filter,
        None => {
            let Some(activated) = wait_to_start() else {
                return Ok(());
            };
            filter_region = activated;
            visible_content_filter(&activated)?
        }
    };
    let configuration = configuration?;
    let mut segments = Vec::new();
    loop {
        let segment = path.with_file_name(format!("recording-part-{}.mp4", segments.len()));
        let on_start = if segments.is_empty() {
            RecordingUpdate::Started
        } else {
            RecordingUpdate::Resumed
        };
        let mut activated_region = None;
        let action = autoreleasepool(|_| {
            record_segment(
                &filter,
                &configuration,
                &segment,
                &actions,
                || {
                    activated_region = wait_to_start();
                    activated_region.is_some_and(|active| {
                        active.control_window_id == filter_region.control_window_id
                    })
                },
                || update(on_start),
            )
        })?;
        let Some(action) = action else {
            let Some(activated) = activated_region else {
                return Ok(());
            };
            // If AppKit assigned a different ID when showing the controls, rebuild the
            // filter before the stream can capture a frame.
            filter_region = activated;
            filter = visible_content_filter(&activated)?;
            continue;
        };
        segments.push(segment);
        if matches!(action, RecordingAction::Stop) {
            break;
        }
        update(RecordingUpdate::Paused);
        if !wait_for_resume(&actions) {
            break;
        }
    }
    finish_segments(&segments, path)
}

fn visible_content_filter(region: &CaptureRegion) -> Result<Retained<AnyObject>, String> {
    if region.control_window_id.is_none() {
        return Err("The recording controls have no native window ID.".into());
    }
    let ShareableContent(content) = shareable_content(false)?;
    content_filter(region, &content)?
        .ok_or_else(|| "ScreenCaptureKit could not exclude the recording controls.".into())
}

fn content_filter(
    region: &CaptureRegion,
    content: &AnyObject,
) -> Result<Option<Retained<AnyObject>>, String> {
    let Some(controls_id) = region.control_window_id else {
        return Ok(None);
    };
    // The dynamic classes and selector signatures below match the ScreenCaptureKit SDK.
    unsafe {
        let displays: Retained<NSArray<AnyObject>> = msg_send![content, displays];
        let display = displays
            .iter()
            .find(|display| {
                let id: u32 = msg_send![display, displayID];
                id == region.display_id
            })
            .ok_or_else(|| "The selected display is no longer available.".to_string())?;
        let windows: Retained<NSArray<AnyObject>> = msg_send![content, windows];
        let pid = std::process::id() as libc::pid_t;
        let Some(controls) = windows.iter().find(|window| {
            let id: u32 = msg_send![window, windowID];
            if id != controls_id {
                return false;
            }
            let owner: Option<Retained<AnyObject>> = msg_send![window, owningApplication];
            owner.is_some_and(|owner| {
                let owner_pid: libc::pid_t = msg_send![&*owner, processID];
                owner_pid == pid
            })
        }) else {
            return Ok(None);
        };
        let excluded = NSArray::from_slice(&[&*controls]);

        let filter_class = screen_capture_class(c"SCContentFilter")?;
        let filter: Allocated<AnyObject> = msg_send![filter_class, alloc];
        let filter: Option<Retained<AnyObject>> = msg_send![
            filter,
            initWithDisplay: &*display,
            excludingWindows: &*excluded
        ];
        filter
            .map(Some)
            .ok_or_else(|| "Could not create the screen recording filter.".to_string())
    }
}

fn record_segment(
    filter: &AnyObject,
    configuration: &AnyObject,
    path: &Path,
    actions: &Receiver<RecordingAction>,
    start_capture: impl FnOnce() -> bool,
    started: impl FnOnce(),
) -> Result<Option<RecordingAction>, String> {
    let url = NSURL::from_file_path(path)
        .ok_or_else(|| "The screen recording output path is invalid.".to_string())?;
    let (events, incoming) = mpsc::channel();
    let delegate: Retained<RecordingDelegate> = unsafe {
        let delegate = RecordingDelegate::alloc().set_ivars(events.clone());
        msg_send![super(delegate), init]
    };
    let output_configuration_class = screen_capture_class(c"SCRecordingOutputConfiguration")?;
    let stream_class = screen_capture_class(c"SCStream")?;
    let output_class = screen_capture_class(c"SCRecordingOutput")?;
    let (stream, output) = unsafe {
        let output_configuration: Retained<AnyObject> = msg_send![output_configuration_class, new];
        // SCRecordingOutputConfiguration defaults to H.264 video in an MPEG-4 file.
        let _: () = msg_send![&*output_configuration, setOutputURL: &*url];

        let stream: Allocated<AnyObject> = msg_send![stream_class, alloc];
        let stream: Option<Retained<AnyObject>> = msg_send![
            stream,
            initWithFilter: filter,
            configuration: configuration,
            delegate: &*delegate
        ];
        let stream =
            stream.ok_or_else(|| "Could not create the screen recording stream.".to_string())?;

        let output: Allocated<AnyObject> = msg_send![output_class, alloc];
        let output: Option<Retained<AnyObject>> = msg_send![
            output,
            initWithConfiguration: &*output_configuration,
            delegate: &*delegate
        ];
        let output =
            output.ok_or_else(|| "Could not create the MP4 recording output.".to_string())?;
        let mut error = std::ptr::null_mut::<NSError>();
        let added: bool = msg_send![&*stream, addRecordingOutput: &*output, error: &mut error as *mut *mut NSError];
        if !added {
            return Err(error.as_ref().map_or_else(
                || "Could not add the MP4 recording output.".into(),
                |error| {
                    format!(
                        "Could not add the MP4 recording output: {}",
                        error.localizedDescription()
                    )
                },
            ));
        }
        (stream, output)
    };

    if !start_capture() {
        return Ok(None);
    }
    let start = RcBlock::new(move |error: *mut NSError| {
        if let Some(error) = unsafe { error.as_ref() } {
            let _ = events.send(RecordingEvent::CaptureFailed(format!(
                "Could not start screen capture: {}",
                error.localizedDescription()
            )));
        }
    });
    unsafe {
        let _: () = msg_send![&*stream, startCaptureWithCompletionHandler: &*start];
    }

    let result = wait_until_started(&incoming).and_then(|()| {
        started();
        wait_for_recording_action(&incoming, actions)
    });
    let stopped = stop_capture(&stream, &delegate, &incoming, result.is_ok());
    // The framework may hold the delegates weakly. Keep our ownership through finalization.
    drop((stream, output, delegate));
    let action = result?;
    stopped?;
    let metadata = fs::metadata(path).map_err(|error| {
        format!("Could not read the finalized screen recording segment: {error}")
    })?;
    if metadata.len() == 0 {
        return Err("The recorder produced an empty video segment.".into());
    }
    Ok(Some(action))
}

fn wait_until_started(incoming: &Receiver<RecordingEvent>) -> Result<(), String> {
    match incoming.recv_timeout(CALLBACK_TIMEOUT) {
        Ok(RecordingEvent::Started) => Ok(()),
        Ok(RecordingEvent::RecordingFailed(error) | RecordingEvent::CaptureFailed(error)) => {
            Err(error)
        }
        Ok(_) => Err("Screen recording ended before it started.".into()),
        Err(_) => Err("Timed out while starting screen recording.".into()),
    }
}

fn wait_for_recording_action(
    incoming: &Receiver<RecordingEvent>,
    actions: &Receiver<RecordingAction>,
) -> Result<RecordingAction, String> {
    loop {
        match incoming.try_recv() {
            Ok(RecordingEvent::RecordingFailed(error) | RecordingEvent::CaptureFailed(error)) => {
                return Err(error)
            }
            Ok(RecordingEvent::Finished | RecordingEvent::CaptureStopped(_))
            | Err(TryRecvError::Disconnected) => {
                return Err("Screen recording ended before it was stopped.".into())
            }
            Ok(RecordingEvent::Started) | Err(TryRecvError::Empty) => (),
        }
        match actions.recv_timeout(STOP_POLL_INTERVAL) {
            Ok(RecordingAction::Stop) | Err(RecvTimeoutError::Disconnected) => {
                return Ok(RecordingAction::Stop);
            }
            Ok(RecordingAction::Pause) => return Ok(RecordingAction::Pause),
            Ok(RecordingAction::Resume) | Err(RecvTimeoutError::Timeout) => (),
        }
    }
}

fn wait_for_resume(actions: &Receiver<RecordingAction>) -> bool {
    loop {
        match actions.recv() {
            Ok(RecordingAction::Resume) => return true,
            Ok(RecordingAction::Stop) | Err(_) => return false,
            Ok(RecordingAction::Pause) => (),
        }
    }
}

fn stop_capture(
    stream: &AnyObject,
    delegate: &RecordingDelegate,
    incoming: &Receiver<RecordingEvent>,
    expect_file: bool,
) -> Result<(), String> {
    let events = delegate.ivars().clone();
    let stop = RcBlock::new(move |error: *mut NSError| {
        let result = match unsafe { error.as_ref() } {
            Some(error) => Err(format!(
                "Could not stop screen capture: {}",
                error.localizedDescription()
            )),
            None => Ok(()),
        };
        let _ = events.send(RecordingEvent::CaptureStopped(result));
    });
    unsafe {
        let _: () = msg_send![stream, stopCaptureWithCompletionHandler: &*stop];
    }

    let deadline = Instant::now() + CALLBACK_TIMEOUT;
    let mut capture_stopped = false;
    let mut file_finalized = !expect_file;
    let mut failure = None;
    while !capture_stopped || !file_finalized {
        match incoming.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
            Ok(RecordingEvent::Started) => (),
            Ok(RecordingEvent::Finished) => file_finalized = true,
            Ok(RecordingEvent::RecordingFailed(error)) => {
                file_finalized = true;
                failure.get_or_insert(error);
            }
            Ok(RecordingEvent::CaptureFailed(error)) => {
                failure.get_or_insert(error);
            }
            Ok(RecordingEvent::CaptureStopped(result)) => {
                capture_stopped = true;
                if let Err(error) = result {
                    failure.get_or_insert(error);
                }
            }
            Err(_) => {
                return Err(failure
                    .unwrap_or_else(|| "Timed out while finalizing screen recording.".into()))
            }
        }
    }
    failure.map_or(Ok(()), Err)
}

fn finish_segments(segments: &[PathBuf], path: &Path) -> Result<(), String> {
    match segments {
        [] => Err("There are no screen recording segments to save.".into()),
        [segment] => fs::rename(segment, path)
            .map_err(|error| format!("Could not save the screen recording: {error}")),
        _ => {
            concatenate_segments(segments, path)?;
            for segment in segments {
                let _ = fs::remove_file(segment);
            }
            Ok(())
        }
    }
}

fn av_foundation_handle() -> Result<*mut libc::c_void, String> {
    // Framework classes and constants remain valid for the process lifetime.
    static HANDLE: OnceLock<usize> = OnceLock::new();
    let handle = *HANDLE.get_or_init(|| unsafe {
        libc::dlopen(
            c"/System/Library/Frameworks/AVFoundation.framework/AVFoundation".as_ptr(),
            libc::RTLD_LAZY | libc::RTLD_LOCAL,
        ) as usize
    }) as *mut libc::c_void;
    if handle.is_null() {
        return Err("Could not load AVFoundation to join the recording segments.".into());
    }
    Ok(handle)
}

fn av_constant(handle: *mut libc::c_void, name: &CStr) -> Result<&'static NSString, String> {
    unsafe {
        libc::dlsym(handle, name.as_ptr())
            .cast::<*const NSString>()
            .as_ref()
            .and_then(|ptr| ptr.as_ref())
    }
    .ok_or_else(|| format!("AVFoundation could not load {}.", name.to_string_lossy()))
}

pub(super) async fn authorize_microphone() -> Result<(), String> {
    let pending = autoreleasepool(|_| {
        let media = av_constant(av_foundation_handle()?, c"AVMediaTypeAudio")?;
        let device = AnyClass::get(c"AVCaptureDevice").ok_or("Could not access the microphone.")?;
        let input: Option<Retained<AnyObject>> =
            unsafe { msg_send![device, defaultDeviceWithMediaType: media] };
        if input.is_none() {
            return Err("There is no default microphone available.".into());
        }
        let authorization: isize =
            unsafe { msg_send![device, authorizationStatusForMediaType: media] };
        match authorization {
            3 => Ok(None), // AVAuthorizationStatusAuthorized
            0 => { // AVAuthorizationStatusNotDetermined
                let (reply, pending) = mpsc::channel();
                let completion = RcBlock::new(move |granted: objc2::runtime::Bool| {
                    let _ = reply.send(granted.as_bool());
                });
                unsafe {
                    let _: () = msg_send![device, requestAccessForMediaType: media, completionHandler: &*completion];
                }
                Ok(Some(pending))
            }
            _ => Err("Microphone access is denied. Allow Clipo in System Settings → Privacy & Security → Microphone.".to_string()),
        }
    })?;
    if let Some(pending) = pending {
        let granted = tauri::async_runtime::spawn_blocking(move || {
            pending.recv_timeout(Duration::from_secs(60))
        })
        .await
        .map_err(|error| error.to_string())?
        .map_err(|_| "Timed out waiting for microphone permission.".to_string())?;
        if !granted {
            return Err("Microphone access is denied. Allow Clipo in System Settings → Privacy & Security → Microphone.".into());
        }
    }
    Ok(())
}

fn concatenate_segments(segments: &[PathBuf], path: &Path) -> Result<(), String> {
    let av = av_foundation_handle()?;
    let video = av_constant(av, c"AVMediaTypeVideo")?;
    let audio = av_constant(av, c"AVMediaTypeAudio")?;
    let preset = av_constant(av, c"AVAssetExportPresetPassthrough")?;
    let mp4 = av_constant(av, c"AVFileTypeMPEG4")?;
    let precise_timing = av_constant(av, c"AVURLAssetPreferPreciseDurationAndTimingKey")?;
    let composition_class = AnyClass::get(c"AVMutableComposition")
        .ok_or_else(|| "Could not load the AVFoundation video composition.".to_string())?;
    let asset_class = AnyClass::get(c"AVURLAsset")
        .ok_or_else(|| "Could not load the AVFoundation video asset.".to_string())?;
    let export_class = AnyClass::get(c"AVAssetExportSession")
        .ok_or_else(|| "Could not load the AVFoundation video exporter.".to_string())?;
    let output = NSURL::from_file_path(path)
        .ok_or_else(|| "The screen recording output path is invalid.".to_string())?;
    let precise = NSNumber::new_bool(true);
    let options = NSDictionary::from_slices(&[precise_timing], &[&*precise]);

    // Advance by video duration so audio priming or trailing samples cannot add paused time.
    unsafe {
        let composition: Retained<AnyObject> = msg_send![composition_class, composition];
        let track: Option<Retained<AnyObject>> = msg_send![
            &*composition, addMutableTrackWithMediaType: video, preferredTrackID: 0_i32
        ];
        let track =
            track.ok_or_else(|| "Could not create a composition video track.".to_string())?;
        let mut audio_tracks = Vec::new();
        let mut at_time = CMTime::ZERO;
        for segment in segments {
            let url = NSURL::from_file_path(segment)
                .ok_or_else(|| "The screen recording segment path is invalid.".to_string())?;
            let asset: Retained<AnyObject> =
                msg_send![asset_class, URLAssetWithURL: &*url, options: &*options];
            load_asset_property(&asset, "tracks")?;
            let tracks: Retained<NSArray<AnyObject>> =
                msg_send![&*asset, tracksWithMediaType: video];
            let source = tracks
                .firstObject()
                .ok_or_else(|| "A screen recording segment has no video track.".to_string())?;
            load_asset_property(&source, "timeRange")?;
            let range: CMTimeRange = msg_send![&*source, timeRange];
            if range.duration.value <= 0 || range.duration.timescale <= 0 {
                return Err("A screen recording segment contains no video duration.".into());
            }
            let mut error = std::ptr::null_mut::<NSError>();
            let inserted: bool = msg_send![
                &*track,
                insertTimeRange: range,
                ofTrack: &*source,
                atTime: at_time,
                error: &mut error as *mut *mut NSError
            ];
            if !inserted {
                return Err(av_error(
                    "Could not join a screen recording segment",
                    error.as_ref(),
                ));
            }
            let segment_audio: Retained<NSArray<AnyObject>> =
                msg_send![&*asset, tracksWithMediaType: audio];
            for (index, audio_source) in segment_audio.iter().enumerate() {
                load_asset_property(&audio_source, "timeRange")?;
                let audio_range: CMTimeRange = msg_send![&*audio_source, timeRange];
                let clipped = CMTimeRangeGetIntersection(range, audio_range);
                if clipped.duration.value <= 0 || clipped.duration.timescale <= 0 {
                    continue;
                }
                while audio_tracks.len() <= index {
                    let destination: Option<Retained<AnyObject>> = msg_send![
                        &*composition, addMutableTrackWithMediaType: audio, preferredTrackID: 0_i32
                    ];
                    audio_tracks
                        .push(destination.ok_or("Could not create a composition audio track.")?);
                }
                let destination = &audio_tracks[index];
                let audio_start = CMTimeAdd(at_time, CMTimeSubtract(clipped.start, range.start));
                let mut error = std::ptr::null_mut::<NSError>();
                let inserted: bool = msg_send![
                    &**destination,
                    insertTimeRange: clipped,
                    ofTrack: &*audio_source,
                    atTime: audio_start,
                    error: &mut error as *mut *mut NSError
                ];
                if !inserted {
                    return Err(av_error(
                        "Could not join a recording audio track",
                        error.as_ref(),
                    ));
                }
            }
            at_time = CMTimeAdd(at_time, range.duration);
        }
        let exporter: Option<Retained<AnyObject>> = msg_send![
            export_class, exportSessionWithAsset: &*composition, presetName: preset
        ];
        let exporter = exporter
            .ok_or_else(|| "Could not create the screen recording export session.".to_string())?;
        let _: () = msg_send![&*exporter, setOutputURL: &*output];
        let _: () = msg_send![&*exporter, setOutputFileType: mp4];
        export_composition(&exporter)
    }
}

fn av_error(context: &str, error: Option<&NSError>) -> String {
    error.map_or_else(
        || format!("{context}."),
        |error| format!("{context}: {}", error.localizedDescription()),
    )
}

fn load_asset_property(object: &AnyObject, property: &str) -> Result<(), String> {
    const LOADED: isize = 2; // AVKeyValueStatusLoaded
    let key = NSString::from_str(property);
    let keys = NSArray::from_slice(&[&*key]);
    let (sender, receiver) = mpsc::channel();
    let completion = RcBlock::new(move || {
        let _ = sender.send(());
    });
    unsafe {
        let _: () = msg_send![object, loadValuesAsynchronouslyForKeys: &*keys, completionHandler: &*completion];
    }
    receiver
        .recv_timeout(CALLBACK_TIMEOUT)
        .map_err(|_| format!("Timed out while loading recording segment {property}."))?;
    unsafe {
        let mut error = std::ptr::null_mut::<NSError>();
        let status: isize =
            msg_send![object, statusOfValueForKey: &*key, error: &mut error as *mut *mut NSError];
        if status != LOADED {
            return Err(av_error(
                &format!("Could not load recording segment {property}"),
                error.as_ref(),
            ));
        }
    }
    Ok(())
}

fn export_composition(exporter: &AnyObject) -> Result<(), String> {
    const COMPLETED: isize = 3; // AVAssetExportSessionStatusCompleted
    let (sender, receiver) = mpsc::channel();
    let completion = RcBlock::new(move || {
        let _ = sender.send(());
    });
    unsafe {
        let _: () = msg_send![exporter, exportAsynchronouslyWithCompletionHandler: &*completion];
    }
    let mut previous_progress = 0.0;
    let mut last_progress = Instant::now();
    loop {
        match receiver.recv_timeout(EXPORT_POLL_INTERVAL) {
            Ok(()) => break,
            Err(RecvTimeoutError::Disconnected) => {
                return Err("The screen recording export ended unexpectedly.".into())
            }
            Err(RecvTimeoutError::Timeout) => {
                let progress: f32 = unsafe { msg_send![exporter, progress] };
                if progress > previous_progress {
                    previous_progress = progress;
                    last_progress = Instant::now();
                } else if last_progress.elapsed() >= EXPORT_STALL_TIMEOUT {
                    unsafe {
                        let _: () = msg_send![exporter, cancelExport];
                    }
                    let _ = receiver.recv_timeout(CALLBACK_TIMEOUT);
                    return Err("Timed out while joining screen recording segments.".into());
                }
            }
        }
    }
    unsafe {
        let status: isize = msg_send![exporter, status];
        if status == COMPLETED {
            Ok(())
        } else {
            let error: Option<Retained<NSError>> = msg_send![exporter, error];
            Err(av_error(
                "Could not export the screen recording",
                error.as_deref(),
            ))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn retina_region() -> CaptureRegion {
        CaptureRegion {
            display_id: 3,
            display_x: -1920,
            display_y: 100,
            scale: 2.0,
            x: 15,
            y: 35,
            width: 640,
            height: 480,
            control_window_id: None,
        }
    }

    #[test]
    fn missing_controls_window_id_prevents_recording_start() {
        let (_stop_signal, stop) = mpsc::channel();
        let error = record_in_pool(
            retina_region(),
            RecordingAudio::default(),
            Path::new("capture.mp4"),
            stop,
            || Some(retina_region()),
            |_| panic!("recording started without a known controls window"),
        )
        .unwrap_err();
        assert_eq!(error, "The recording controls have no native window ID.");
    }

    #[test]
    fn stopping_while_paused_does_not_resume_capture() {
        let (sender, actions) = mpsc::channel();
        sender.send(RecordingAction::Stop).unwrap();
        assert!(!wait_for_resume(&actions));
    }

    #[test]
    fn native_recording_delegate_translates_lifecycle_callbacks() {
        if !available() {
            return;
        }

        let (events, incoming) = mpsc::channel();
        let delegate: Retained<RecordingDelegate> = unsafe {
            let delegate = RecordingDelegate::alloc().set_ivars(events);
            msg_send![super(delegate), init]
        };
        let output = NSObject::new();
        unsafe {
            let _: () = msg_send![&*delegate, recordingOutputDidStartRecording: &*output];
            let _: () = msg_send![&*delegate, recordingOutputDidFinishRecording: &*output];
        }
        assert!(matches!(incoming.try_recv(), Ok(RecordingEvent::Started)));
        assert!(matches!(incoming.try_recv(), Ok(RecordingEvent::Finished)));
    }

    #[test]
    fn crop_uses_display_local_points_without_the_desktop_origin() {
        let region = retina_region();

        let rect = source_rect(&region);
        assert_eq!((rect.origin.x, rect.origin.y), (7.5, 17.5));
        assert_eq!((rect.size.width, rect.size.height), (320.0, 240.0));

        if available() {
            let configuration = stream_configuration(&region, RecordingAudio::default()).unwrap();
            unsafe {
                let native_rect: NSRect = msg_send![&*configuration, sourceRect];
                let width: usize = msg_send![&*configuration, width];
                let height: usize = msg_send![&*configuration, height];
                let audio: bool = msg_send![&*configuration, capturesAudio];
                let microphone: bool = msg_send![&*configuration, captureMicrophone];
                assert_eq!(native_rect, rect);
                assert_eq!((width, height), (640, 480));
                assert!(!audio && !microphone);
            }
        }
    }

    #[test]
    fn stream_configures_microphone_and_system_audio_independently() {
        if !available() {
            return;
        }
        for microphone in [false, true] {
            for system in [false, true] {
                let audio = RecordingAudio { microphone, system };
                let config = stream_configuration(&retina_region(), audio).unwrap();
                let actual_mic: bool = unsafe { msg_send![&*config, captureMicrophone] };
                let actual_system: bool = unsafe { msg_send![&*config, capturesAudio] };
                assert_eq!((actual_mic, actual_system), (microphone, system));
            }
        }
    }
}
