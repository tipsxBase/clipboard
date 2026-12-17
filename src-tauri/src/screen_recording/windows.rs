use super::{CaptureRegion, RecordingAction, RecordingAudio, RecordingUpdate};
#[path = "windows_audio.rs"]
mod audio;
use screenshots::Screen;
use std::{
    ffi::{c_void, CStr},
    os::windows::ffi::OsStrExt,
    path::Path,
    ptr, slice,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{Receiver, RecvTimeoutError},
        Arc,
    },
    time::{Duration, Instant},
};
use windows::{
    core::{factory, w, ComInterface, Error, IInspectable, HRESULT, PCSTR, PCWSTR},
    Foundation::TypedEventHandler,
    Graphics::{
        Capture::{
            Direct3D11CaptureFrame, Direct3D11CaptureFramePool, GraphicsCaptureItem,
            GraphicsCaptureSession,
        },
        DirectX::{Direct3D11::IDirect3DDevice, DirectXPixelFormat},
        SizeInt32,
    },
    Win32::{
        Foundation::{FreeLibrary, E_POINTER, HANDLE, HMODULE, RPC_E_CHANGED_MODE},
        Graphics::{
            Direct3D::{D3D_DRIVER_TYPE_HARDWARE, D3D_DRIVER_TYPE_WARP},
            Direct3D11::{
                D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext, ID3D11Texture2D, D3D11_BOX,
                D3D11_CPU_ACCESS_READ, D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_MAPPED_SUBRESOURCE,
                D3D11_MAP_READ, D3D11_SDK_VERSION, D3D11_TEXTURE2D_DESC, D3D11_USAGE_STAGING,
            },
            Dxgi::{
                Common::{DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_SAMPLE_DESC},
                IDXGIDevice,
            },
            Gdi::HMONITOR,
        },
        Media::MediaFoundation::{
            IMFMediaBuffer, IMFMediaType, IMFSample, IMFSinkWriter, MFMediaType_Video,
            MFNominalRange_16_235, MFVideoFormat_H264, MFVideoFormat_NV12,
            MFVideoInterlace_Progressive, MFVideoPrimaries_BT709, MFVideoTransFunc_709,
            MFVideoTransferMatrix_BT709, MFSTARTUP_NOSOCKET, MF_MT_AVG_BITRATE,
            MF_MT_DEFAULT_STRIDE, MF_MT_FRAME_RATE, MF_MT_FRAME_SIZE, MF_MT_INTERLACE_MODE,
            MF_MT_MAJOR_TYPE, MF_MT_PIXEL_ASPECT_RATIO, MF_MT_SUBTYPE, MF_MT_TRANSFER_FUNCTION,
            MF_MT_VIDEO_NOMINAL_RANGE, MF_MT_VIDEO_PRIMARIES, MF_MT_YUV_MATRIX, MF_VERSION,
        },
        System::{
            Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED},
            WinRT::{
                Direct3D11::{CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess},
                Graphics::Capture::IGraphicsCaptureItemInterop,
            },
        },
    },
};

const FRAME_RATE: u32 = 30;
const FRAME_INTERVAL: Duration = Duration::from_nanos(1_000_000_000 / FRAME_RATE as u64);
const SAMPLE_TICK: Duration = Duration::from_nanos(100);
const POLL_INTERVAL: Duration = Duration::from_millis(8);
const FIRST_FRAME_TIMEOUT: Duration = Duration::from_secs(3);

#[repr(C)]
struct WindowsVersion {
    size: u32,
    major: u32,
    minor: u32,
    build: u32,
    platform: u32,
    service_pack: [u16; 128],
}

#[link(name = "ntdll")]
extern "system" {
    fn RtlGetVersion(version: *mut WindowsVersion) -> i32;
}

fn supports_controls_exclusion() -> bool {
    // Windows 10 2004 introduced exclusion of the whole controls window.
    let mut version = WindowsVersion {
        size: std::mem::size_of::<WindowsVersion>() as u32,
        major: 0,
        minor: 0,
        build: 0,
        platform: 0,
        service_pack: [0; 128],
    };
    let status = unsafe { RtlGetVersion(&mut version) };
    status >= 0 && (version.major > 10 || (version.major == 10 && version.build >= 19041))
}

struct ComApartment(bool);

impl ComApartment {
    fn initialize() -> windows::core::Result<Self> {
        match unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) } {
            Ok(()) => Ok(Self(true)),
            // Availability may be queried from the GUI's existing STA.
            Err(error) if error.code() == RPC_E_CHANGED_MODE => Ok(Self(false)),
            Err(error) => Err(error),
        }
    }
}

impl Drop for ComApartment {
    fn drop(&mut self) {
        if self.0 {
            unsafe { CoUninitialize() };
        }
    }
}

type Procedure = unsafe extern "system" fn() -> isize;
type MfObject = unsafe extern "system" fn(*mut *mut c_void) -> HRESULT;
type MfBuffer = unsafe extern "system" fn(u32, *mut *mut c_void) -> HRESULT;
type MfWriter =
    unsafe extern "system" fn(PCWSTR, *mut c_void, *mut c_void, *mut *mut c_void) -> HRESULT;

#[link(name = "kernel32")]
extern "system" {
    fn LoadLibraryExW(name: PCWSTR, file: HANDLE, flags: u32) -> HMODULE;
    fn GetProcAddress(module: HMODULE, name: PCSTR) -> Option<Procedure>;
}

struct SystemLibrary(HMODULE);

impl SystemLibrary {
    fn load(name: PCWSTR) -> windows::core::Result<Self> {
        const LOAD_LIBRARY_SEARCH_SYSTEM32: u32 = 0x0000_0800;
        let handle =
            unsafe { LoadLibraryExW(name, HANDLE::default(), LOAD_LIBRARY_SEARCH_SYSTEM32) };
        if handle.0 == 0 {
            return Err(Error::from_win32());
        }
        Ok(Self(handle))
    }

    fn procedure(&self, name: &CStr) -> windows::core::Result<Procedure> {
        unsafe { GetProcAddress(self.0, PCSTR(name.as_ptr().cast())) }.ok_or_else(Error::from_win32)
    }
}

impl Drop for SystemLibrary {
    fn drop(&mut self) {
        let _ = unsafe { FreeLibrary(self.0) };
    }
}

struct MediaFoundation {
    _platform: SystemLibrary,
    _read_write: SystemLibrary,
    shutdown: unsafe extern "system" fn() -> HRESULT,
    create_type: MfObject,
    create_sample: MfObject,
    create_buffer: MfBuffer,
    create_writer: MfWriter,
}

impl MediaFoundation {
    fn initialize() -> windows::core::Result<Self> {
        // These DLLs may be absent on Windows N. Resolve their exports only when
        // recording is requested or probed so their absence cannot block app startup.
        let platform = SystemLibrary::load(w!("mfplat.dll"))?;
        let read_write = SystemLibrary::load(w!("mfreadwrite.dll"))?;
        // Each type below matches the corresponding Media Foundation export's ABI.
        let (startup, shutdown, create_type, create_sample, create_buffer, create_writer) = unsafe {
            (
                std::mem::transmute::<Procedure, unsafe extern "system" fn(u32, u32) -> HRESULT>(
                    platform.procedure(c"MFStartup")?,
                ),
                std::mem::transmute::<Procedure, unsafe extern "system" fn() -> HRESULT>(
                    platform.procedure(c"MFShutdown")?,
                ),
                std::mem::transmute::<Procedure, MfObject>(
                    platform.procedure(c"MFCreateMediaType")?,
                ),
                std::mem::transmute::<Procedure, MfObject>(platform.procedure(c"MFCreateSample")?),
                std::mem::transmute::<Procedure, MfBuffer>(
                    platform.procedure(c"MFCreateMemoryBuffer")?,
                ),
                std::mem::transmute::<Procedure, MfWriter>(
                    read_write.procedure(c"MFCreateSinkWriterFromURL")?,
                ),
            )
        };
        unsafe { startup(MF_VERSION, MFSTARTUP_NOSOCKET).ok()? };
        Ok(Self {
            _platform: platform,
            _read_write: read_write,
            shutdown,
            create_type,
            create_sample,
            create_buffer,
            create_writer,
        })
    }

    fn memory(&self, bytes: u32) -> windows::core::Result<IMFMediaBuffer> {
        let mut buffer = ptr::null_mut();
        unsafe { (self.create_buffer)(bytes, &mut buffer).from_abi(buffer) }
    }

    fn sample(&self) -> windows::core::Result<IMFSample> {
        let mut sample = ptr::null_mut();
        unsafe { (self.create_sample)(&mut sample).from_abi(sample) }
    }
}

impl Drop for MediaFoundation {
    fn drop(&mut self) {
        let _ = unsafe { (self.shutdown)() };
    }
}

pub(super) fn available() -> bool {
    supports_controls_exclusion()
        && ComApartment::initialize().is_ok_and(|_apartment| {
            GraphicsCaptureSession::IsSupported().unwrap_or(false)
                && factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>().is_ok()
                && MediaFoundation::initialize().is_ok()
        })
}

fn capture_item(region: &CaptureRegion) -> Result<GraphicsCaptureItem, String> {
    let screen = Screen::all()
        .map_err(|error| format!("Could not enumerate displays: {error}"))?
        .into_iter()
        .find(|screen| screen.display_info.id == region.display_id)
        .ok_or_else(|| "The selected display is no longer available".to_string())?;
    let display = screen.display_info;
    if (display.x, display.y) != (region.display_x, region.display_y)
        || (f64::from(display.scale_factor) - region.scale).abs() > 0.001
    {
        return Err(
            "The selected display changed after the recording region was selected".to_string(),
        );
    }

    // screenshots uses another windows crate version. The raw HMONITOR value is unchanged.
    let monitor = HMONITOR(display.raw_handle.0);
    let interop = factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()
        .map_err(|error| format!("Could not activate Windows Graphics Capture: {error}"))?;
    unsafe { interop.CreateForMonitor(monitor) }
        .map_err(|error| format!("Could not capture the selected display: {error}"))
}

fn capture_device() -> windows::core::Result<(ID3D11Device, ID3D11DeviceContext)> {
    let mut device = None;
    let mut context = None;
    let mut create = |driver| unsafe {
        D3D11CreateDevice(
            None,
            driver,
            HMODULE::default(),
            D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            None,
            D3D11_SDK_VERSION,
            Some(&mut device),
            None,
            Some(&mut context),
        )
    };
    create(D3D_DRIVER_TYPE_HARDWARE).or_else(|_| create(D3D_DRIVER_TYPE_WARP))?;
    device.zip(context).ok_or_else(|| E_POINTER.into())
}

struct Crop {
    area: D3D11_BOX,
    width: u32,
    height: u32,
    nv12_bytes: u32,
}

impl Crop {
    fn new(region: &CaptureRegion, size: SizeInt32) -> Result<Self, String> {
        let right = region.x.checked_add(region.width);
        let bottom = region.y.checked_add(region.height);
        let bytes = u64::from(region.width) * u64::from(region.height);
        if region.width == 0
            || region.height == 0
            || region.width % 2 != 0
            || region.height % 2 != 0
            || size.Width <= 0
            || size.Height <= 0
            || right.is_none_or(|right| right > size.Width as u32)
            || bottom.is_none_or(|bottom| bottom > size.Height as u32)
            || bytes > u64::from(u32::MAX) * 2 / 3
        {
            return Err("The video region does not fit the selected display".to_string());
        }

        Ok(Self {
            area: D3D11_BOX {
                left: region.x,
                top: region.y,
                right: right.unwrap(),
                bottom: bottom.unwrap(),
                front: 0,
                back: 1,
            },
            width: region.width,
            height: region.height,
            nv12_bytes: (bytes * 3 / 2) as u32,
        })
    }

    fn staging_texture(&self, device: &ID3D11Device) -> windows::core::Result<ID3D11Texture2D> {
        let description = D3D11_TEXTURE2D_DESC {
            Width: self.width,
            Height: self.height,
            MipLevels: 1,
            ArraySize: 1,
            Format: DXGI_FORMAT_B8G8R8A8_UNORM,
            SampleDesc: DXGI_SAMPLE_DESC {
                Count: 1,
                Quality: 0,
            },
            Usage: D3D11_USAGE_STAGING,
            CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as _,
            ..Default::default()
        };
        let mut texture = None;
        unsafe { device.CreateTexture2D(&description, None, Some(&mut texture))? };
        texture.ok_or_else(|| E_POINTER.into())
    }

    fn sample(
        &self,
        media: &MediaFoundation,
        frame: &Direct3D11CaptureFrame,
        context: &ID3D11DeviceContext,
        staging: &ID3D11Texture2D,
    ) -> windows::core::Result<IMFSample> {
        let surface = frame.Surface()?.cast::<IDirect3DDxgiInterfaceAccess>()?;
        let source: ID3D11Texture2D = unsafe { surface.GetInterface()? };

        let buffer = media.memory(self.nv12_bytes)?;
        let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
        let mut target = ptr::null_mut();
        unsafe {
            context.CopySubresourceRegion(staging, 0, 0, 0, 0, &source, 0, Some(&self.area));
            context.Map(staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))?;
        }
        let lock = unsafe { buffer.Lock(&mut target, None, None) };
        if lock.is_ok() {
            // Map gives Height rows of RowPitch bytes. Lock gives the requested NV12 capacity.
            let pitch = mapped.RowPitch as usize;
            let height = self.height as usize;
            let width = self.width as usize;
            let source =
                unsafe { slice::from_raw_parts(mapped.pData.cast::<u8>(), pitch * height) };
            let destination =
                unsafe { slice::from_raw_parts_mut(target, self.nv12_bytes as usize) };
            bgra_to_nv12(source, pitch, width, height, destination);
        }
        unsafe { context.Unmap(staging, 0) };
        lock?;
        unsafe {
            buffer.Unlock()?;
            buffer.SetCurrentLength(self.nv12_bytes)?;
            let sample = media.sample()?;
            sample.AddBuffer(&buffer)?;
            Ok(sample)
        }
    }
}

fn video_type(
    media: &MediaFoundation,
    crop: &Crop,
    subtype: &windows::core::GUID,
) -> windows::core::Result<IMFMediaType> {
    let mut raw_type = ptr::null_mut();
    let media_type: IMFMediaType =
        unsafe { (media.create_type)(&mut raw_type).from_abi(raw_type)? };
    unsafe {
        media_type.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
        media_type.SetGUID(&MF_MT_SUBTYPE, subtype)?;
        media_type.SetUINT64(
            &MF_MT_FRAME_SIZE,
            (u64::from(crop.width) << 32) | u64::from(crop.height),
        )?;
        media_type.SetUINT64(&MF_MT_FRAME_RATE, (u64::from(FRAME_RATE) << 32) | 1)?;
        media_type.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, (1 << 32) | 1)?;
        media_type.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)?;
        media_type.SetUINT32(&MF_MT_YUV_MATRIX, MFVideoTransferMatrix_BT709.0 as u32)?;
        media_type.SetUINT32(&MF_MT_VIDEO_NOMINAL_RANGE, MFNominalRange_16_235.0 as u32)?;
        media_type.SetUINT32(&MF_MT_VIDEO_PRIMARIES, MFVideoPrimaries_BT709.0 as u32)?;
        media_type.SetUINT32(&MF_MT_TRANSFER_FUNCTION, MFVideoTransFunc_709.0 as u32)?;
    }
    Ok(media_type)
}

fn start_writer(
    media: &MediaFoundation,
    path: &Path,
    crop: &Crop,
    has_audio: bool,
) -> windows::core::Result<(IMFSinkWriter, u32, Option<u32>)> {
    let path: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let output = video_type(media, crop, &MFVideoFormat_H264)?;
    let input = video_type(media, crop, &MFVideoFormat_NV12)?;
    let bitrate = (u64::from(crop.width) * u64::from(crop.height) * 4).clamp(300_000, 32_000_000);
    unsafe {
        output.SetUINT32(&MF_MT_AVG_BITRATE, bitrate as u32)?;
        input.SetUINT32(&MF_MT_DEFAULT_STRIDE, crop.width)?;
        let mut raw_writer = ptr::null_mut();
        let writer: IMFSinkWriter = (media.create_writer)(
            PCWSTR(path.as_ptr()),
            ptr::null_mut(),
            ptr::null_mut(),
            &mut raw_writer,
        )
        .from_abi(raw_writer)?;
        let stream = writer.AddStream(&output)?;
        writer.SetInputMediaType(stream, &input, None)?;
        let audio_stream = has_audio
            .then(|| audio::add_stream(media, &writer))
            .transpose()?;
        writer.BeginWriting()?;
        Ok((writer, stream, audio_stream))
    }
}

fn write_sample(
    writer: &IMFSinkWriter,
    stream: u32,
    sample: &IMFSample,
    timestamp: Duration,
    duration: Duration,
) -> Result<(), String> {
    // Media Foundation timestamps use 100 ns units.
    let timestamp = (timestamp.as_nanos() / 100) as i64;
    let duration = ((duration.as_nanos() / 100) as i64).max(1);
    unsafe {
        sample
            .SetSampleTime(timestamp)
            .and_then(|()| sample.SetSampleDuration(duration))
            .and_then(|()| writer.WriteSample(stream, sample))
    }
    .map_err(|error| format!("Could not encode a Windows recording frame: {error}"))
}

#[derive(Default)]
struct RecordingTimeline {
    completed: Duration,
    segment_start: Option<Instant>,
}

impl RecordingTimeline {
    fn frame_time(&mut self, now: Instant) -> Duration {
        let start = *self.segment_start.get_or_insert(now);
        self.completed + now.duration_since(start)
    }

    fn end_segment(&mut self, now: Instant, minimum_end: Duration) -> Duration {
        if let Some(start) = self.segment_start.take() {
            self.completed = (self.completed + now.duration_since(start)).max(minimum_end);
        }
        self.completed
    }
}

struct CaptureSource {
    session: GraphicsCaptureSession,
    frames: Direct3D11CaptureFramePool,
}

impl CaptureSource {
    fn prepare(
        device: &IDirect3DDevice,
        item: &GraphicsCaptureItem,
        size: SizeInt32,
    ) -> Result<Self, String> {
        let frames = Direct3D11CaptureFramePool::CreateFreeThreaded(
            device,
            DirectXPixelFormat::B8G8R8A8UIntNormalized,
            2,
            size,
        )
        .map_err(|error| format!("Could not create the Windows recording frame pool: {error}"))?;
        let session = frames
            .CreateCaptureSession(item)
            .map_err(|error| format!("Could not create a Windows recording session: {error}"))?;
        Ok(Self { session, frames })
    }

    fn start(&self) -> Result<(), String> {
        self.session
            .StartCapture()
            .map_err(|error| format!("Could not start Windows screen capture: {error}"))
    }

    fn latest_frame(&self) -> Result<Option<Direct3D11CaptureFrame>, String> {
        let mut frame: Option<Direct3D11CaptureFrame> = None;
        for _ in 0..2 {
            match self.frames.TryGetNextFrame() {
                Ok(next) => {
                    if let Some(older) = frame.replace(next) {
                        let _ = older.Close();
                    }
                }
                // windows-rs 0.52 reports a null interface returned on success as
                // an error carrying a successful HRESULT.
                Err(error) if error.code().is_ok() => break,
                Err(error) => {
                    return Err(format!("Could not read a Windows recording frame: {error}"));
                }
            }
        }
        Ok(frame)
    }
}

impl Drop for CaptureSource {
    fn drop(&mut self) {
        let _ = self.session.Close();
        let _ = self.frames.Close();
    }
}

pub(super) fn record(
    region: CaptureRegion,
    audio: RecordingAudio,
    path: &Path,
    actions: Receiver<RecordingAction>,
    mut wait_to_start: impl FnMut() -> Option<CaptureRegion>,
    update: impl Fn(RecordingUpdate),
) -> Result<(), String> {
    let _apartment = ComApartment::initialize()
        .map_err(|error| format!("Could not initialize Windows COM: {error}"))?;
    if !supports_controls_exclusion() || !GraphicsCaptureSession::IsSupported().unwrap_or(false) {
        return Err("Windows screen recording requires Windows 10 version 2004 or later and a capture-capable graphics device".to_string());
    }
    let media = MediaFoundation::initialize()
        .map_err(|error| format!("Could not initialize Windows Media Foundation: {error}"))?;
    let item = capture_item(&region)?;
    let size = item
        .Size()
        .map_err(|error| format!("Could not read the selected display size: {error}"))?;
    let crop = Crop::new(&region, size)?;
    let (device, context) = capture_device()
        .map_err(|error| format!("Could not initialize the Direct3D recording device: {error}"))?;
    let staging = crop
        .staging_texture(&device)
        .map_err(|error| format!("Could not allocate the Direct3D recording crop: {error}"))?;
    let graphics_device: IDirect3DDevice = device
        .cast::<IDXGIDevice>()
        .and_then(|device| unsafe { CreateDirect3D11DeviceFromDXGIDevice(&device) })
        .and_then(|device| device.cast())
        .map_err(|error| {
            format!("Could not share the recording device with Windows Graphics Capture: {error}")
        })?;
    let closed = Arc::new(AtomicBool::new(false));
    let source_closed = closed.clone();
    let closed_token = item
        .Closed(
            &TypedEventHandler::<GraphicsCaptureItem, IInspectable>::new(move |_, _| {
                source_closed.store(true, Ordering::Relaxed);
                Ok(())
            }),
        )
        .map_err(|error| format!("Could not monitor the Windows recording source: {error}"))?;

    let recording = (|| {
        let audio_capture = audio::RecordingAudioCapture::prepare(audio)?;
        let (writer, stream, audio_stream) =
            start_writer(&media, path, &crop, audio_capture.is_some()).map_err(|error| {
                format!(
                    "Could not start the Windows MP4 encoder at {}×{}: {error}",
                    crop.width, crop.height
                )
            })?;
        let mut recorded_audio = audio_capture.zip(audio_stream);
        let initial_source = CaptureSource::prepare(&graphics_device, &item, size)?;
        if wait_to_start().is_none() {
            return Ok(());
        }
        if let Some((audio_capture, _)) = &mut recorded_audio {
            audio_capture.start()?;
        }
        initial_source.start()?;
        let mut source = Some(initial_source);
        let mut capture_start = Instant::now();
        let mut timeline = RecordingTimeline::default();
        let mut notification = Some(RecordingUpdate::Started);
        let mut next_capture = capture_start;
        let mut pending = None;
        let mut has_frames = false;
        loop {
            let action = if source.is_some() {
                let wait = next_capture
                    .saturating_duration_since(Instant::now())
                    .min(POLL_INTERVAL);
                actions.recv_timeout(wait)
            } else {
                actions.recv().map_err(|_| RecvTimeoutError::Disconnected)
            };
            match action {
                Ok(RecordingAction::Pause | RecordingAction::Stop)
                | Err(RecvTimeoutError::Disconnected) => {
                    let stopping = !matches!(action, Ok(RecordingAction::Pause));
                    let now = Instant::now();
                    if let Some(active_source) = source.take() {
                        drop(active_source);
                        if let Some((last, last_time)) = pending.take() {
                            let minimum = if stopping {
                                FRAME_INTERVAL
                            } else {
                                SAMPLE_TICK
                            };
                            let end = timeline.end_segment(now, last_time + minimum);
                            write_sample(&writer, stream, &last, last_time, end - last_time)?;
                            if let Some((audio_capture, audio_stream)) = &mut recorded_audio {
                                audio_capture.flush(&media, &writer, *audio_stream, end, true)?;
                            }
                        }
                        if !stopping {
                            if let Some((audio_capture, _)) = &mut recorded_audio {
                                audio_capture.pause()?;
                            }
                            update(RecordingUpdate::Paused);
                        }
                    }
                    if stopping {
                        break;
                    }
                    continue;
                }
                Ok(RecordingAction::Resume) => {
                    if source.is_none() {
                        if closed.load(Ordering::Relaxed) {
                            return Err("The selected display closed while recording was paused"
                                .to_string());
                        }
                        // A new pool ensures only frames captured after Resume reach the encoder.
                        let resumed_source = CaptureSource::prepare(&graphics_device, &item, size)?;
                        if let Some((audio_capture, _)) = &mut recorded_audio {
                            audio_capture.start()?;
                        }
                        resumed_source.start()?;
                        source = Some(resumed_source);
                        capture_start = Instant::now();
                        next_capture = capture_start;
                        notification = Some(RecordingUpdate::Resumed);
                    }
                    continue;
                }
                Err(RecvTimeoutError::Timeout) => {}
            }
            let Some(source) = &source else { continue };
            let now = Instant::now();
            if closed.load(Ordering::Relaxed) {
                return Err("The selected display closed during recording".to_string());
            }
            if pending.is_none() && now.duration_since(capture_start) > FIRST_FRAME_TIMEOUT {
                return Err("Windows screen capture did not produce its first frame".to_string());
            }
            if let (Some((audio_capture, audio_stream)), Some(segment_start)) =
                (&mut recorded_audio, timeline.segment_start)
            {
                audio_capture.flush(
                    &media,
                    &writer,
                    *audio_stream,
                    timeline.completed + now.duration_since(segment_start),
                    false,
                )?;
            }
            if now < next_capture {
                continue;
            }

            let Some(frame) = source.latest_frame()? else {
                next_capture = now + POLL_INTERVAL;
                continue;
            };
            let content_size = frame.ContentSize().map_err(|error| {
                format!("Could not read the Windows recording frame size: {error}")
            })?;
            if content_size.Width != size.Width || content_size.Height != size.Height {
                return Err("The selected display resolution changed during recording".to_string());
            }

            let sample = crop
                .sample(&media, &frame, &context, &staging)
                .map_err(|error| format!("Could not read the Windows recording crop: {error}"))?;
            let timestamp = timeline.frame_time(now);
            if let Some((audio_capture, _)) = &mut recorded_audio {
                if notification.is_some() {
                    let video_tick = frame.SystemRelativeTime().map_err(|error| {
                        format!("Could not align Windows recording audio to the video: {error}")
                    })?;
                    audio_capture.anchor_to_video(video_tick.Duration, timestamp);
                }
            }
            let _ = frame.Close();
            if let Some((previous, previous_time)) = pending.replace((sample, timestamp)) {
                write_sample(
                    &writer,
                    stream,
                    &previous,
                    previous_time,
                    timestamp - previous_time,
                )?;
            }
            has_frames = true;
            if let Some(notification) = notification.take() {
                update(notification);
            }
            next_capture = now + FRAME_INTERVAL;
        }
        if !has_frames {
            return Err("Windows screen recording stopped before capturing a frame".to_string());
        }
        drop(recorded_audio);
        unsafe { writer.Finalize() }
            .map_err(|error| format!("Could not finalize the Windows MP4: {error}"))
    })();

    let _ = item.RemoveClosed(closed_token);
    recording
}

fn bgra_to_nv12(bgra: &[u8], pitch: usize, width: usize, height: usize, nv12: &mut [u8]) {
    let (luma, chroma) = nv12.split_at_mut(width * height);
    for ((src_rows, y_rows), uv_row) in bgra
        .chunks_exact(pitch * 2)
        .zip(luma.chunks_exact_mut(width * 2))
        .zip(chroma.chunks_exact_mut(width))
    {
        let (top, bottom) = src_rows.split_at(pitch);
        let (top_y, bottom_y) = y_rows.split_at_mut(width);
        for ((((top, bottom), top_y), bottom_y), uv) in top
            .chunks_exact(8)
            .zip(bottom.chunks_exact(8))
            .zip(top_y.chunks_exact_mut(2))
            .zip(bottom_y.chunks_exact_mut(2))
            .zip(uv_row.chunks_exact_mut(2))
        {
            let mut blue = 0;
            let mut green = 0;
            let mut red = 0;
            for (pixel, y) in top
                .chunks_exact(4)
                .chain(bottom.chunks_exact(4))
                .zip(top_y.iter_mut().chain(bottom_y))
            {
                let (b, g, r) = (
                    i32::from(pixel[0]),
                    i32::from(pixel[1]),
                    i32::from(pixel[2]),
                );
                // Fixed-point limited-range BT.709. Alpha is unused.
                *y = (16 + ((47 * r + 157 * g + 16 * b + 128) >> 8)) as u8;
                blue += b;
                green += g;
                red += r;
            }
            uv[0] = (128 + ((-26 * red - 86 * green + 112 * blue + 512) >> 10)) as u8;
            uv[1] = (128 + ((112 * red - 102 * green - 10 * blue + 512) >> 10)) as u8;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{bgra_to_nv12, RecordingTimeline};
    use std::time::{Duration, Instant};

    #[test]
    fn stops_at_the_last_active_time_when_the_recording_is_paused() {
        let start = Instant::now();
        let at = |seconds| start + Duration::from_secs(seconds);
        let mut timeline = RecordingTimeline::default();

        assert_eq!(timeline.frame_time(at(0)), Duration::ZERO);
        assert_eq!(timeline.frame_time(at(1)), Duration::from_secs(1));
        assert_eq!(
            timeline.end_segment(at(2), Duration::ZERO),
            Duration::from_secs(2)
        );

        assert_eq!(timeline.frame_time(at(12)), Duration::from_secs(2));
        assert_eq!(timeline.frame_time(at(13)), Duration::from_secs(3));
        assert_eq!(
            timeline.end_segment(at(14), Duration::ZERO),
            Duration::from_secs(4)
        );
        assert_eq!(
            timeline.end_segment(at(30), Duration::ZERO),
            Duration::from_secs(4)
        );
    }

    #[test]
    fn preserves_row_order_and_uses_all_four_pixels_for_chroma() {
        let bgra = [
            0, 0, 255, 255, 0, 255, 0, 255, 255, 255, 255, 255, // red, green, padding
            255, 0, 0, 0, 255, 255, 255, 0, 0, 0, 0, 0, // blue, white, padding
        ];
        let mut nv12 = [0; 6];

        bgra_to_nv12(&bgra, 12, 2, 2, &mut nv12);

        assert_eq!(nv12, [63, 172, 32, 235, 128, 128]);
    }

    #[test]
    fn interleaves_uv_for_saturated_color_blocks() {
        let bgra = [
            0, 0, 255, 255, 0, 0, 255, 255, 255, 0, 0, 255, 255, 0, 0, 255, 0, 0, 255, 255, 0, 0,
            255, 255, 255, 0, 0, 255, 255, 0, 0, 255,
        ];
        let mut nv12 = [0; 12];

        bgra_to_nv12(&bgra, 16, 4, 2, &mut nv12);

        assert_eq!(nv12, [63, 63, 32, 32, 63, 63, 32, 32, 102, 240, 240, 118]);
    }
}
