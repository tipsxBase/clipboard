use std::{collections::VecDeque, ptr, slice, time::Duration};
use windows::{
    core::GUID,
    Win32::{
        Media::{
            Audio::{
                eCapture, eConsole, eRender, IAudioCaptureClient, IAudioClient,
                IMMDeviceEnumerator, MMDeviceEnumerator, AUDCLNT_BUFFERFLAGS_SILENT,
                AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR, AUDCLNT_SHAREMODE_SHARED,
                AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM, AUDCLNT_STREAMFLAGS_LOOPBACK,
                AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY, WAVEFORMATEX, WAVE_FORMAT_PCM,
            },
            MediaFoundation::{
                IMFMediaType, IMFSinkWriter, MFAudioFormat_AAC, MFAudioFormat_PCM,
                MFMediaType_Audio, MF_MT_AAC_PAYLOAD_TYPE, MF_MT_AUDIO_AVG_BYTES_PER_SECOND,
                MF_MT_AUDIO_BITS_PER_SAMPLE, MF_MT_AUDIO_BLOCK_ALIGNMENT, MF_MT_AUDIO_NUM_CHANNELS,
                MF_MT_AUDIO_SAMPLES_PER_SECOND, MF_MT_MAJOR_TYPE, MF_MT_SUBTYPE,
            },
        },
        System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER},
    },
};

use super::super::audio_timeline::{
    frame_count, mix_packets, ticks_at_frame, AudioClock, Packet, CHANNELS, FRAME_BYTES,
    SAMPLE_RATE,
};
use super::{MediaFoundation, RecordingAudio};

const CHUNK_FRAMES: usize = 480;
const PACKET_MARGIN: Duration = Duration::from_millis(80);

struct AudioInput {
    client: IAudioClient,
    capture: IAudioCaptureClient,
    packets: VecDeque<Packet>,
    next_frame: Option<i64>,
    name: &'static str,
}

impl AudioInput {
    fn open(loopback: bool, name: &'static str) -> Result<Self, String> {
        let data_flow = if loopback { eRender } else { eCapture };
        let format = WAVEFORMATEX {
            wFormatTag: WAVE_FORMAT_PCM as u16,
            nChannels: CHANNELS as u16,
            nSamplesPerSec: SAMPLE_RATE,
            nAvgBytesPerSec: SAMPLE_RATE * FRAME_BYTES,
            nBlockAlign: FRAME_BYTES as u16,
            wBitsPerSample: 16,
            cbSize: 0,
        };
        let mut flags =
            AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
        if loopback {
            flags |= AUDCLNT_STREAMFLAGS_LOOPBACK;
        }
        let open = || -> windows::core::Result<Self> {
            unsafe {
                let devices: IMMDeviceEnumerator =
                    CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_INPROC_SERVER)?;
                let endpoint = devices.GetDefaultAudioEndpoint(data_flow, eConsole)?;
                let client: IAudioClient = endpoint.Activate(CLSCTX_INPROC_SERVER, None)?;
                // Allocate a shared-mode buffer before the countdown completes.
                client.Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 5_000_000, 0, &format, None)?;
                let capture = client.GetService()?;
                Ok(Self {
                    client,
                    capture,
                    packets: VecDeque::new(),
                    next_frame: None,
                    name,
                })
            }
        };
        open().map_err(|error| format!("Could not open the Windows {name}: {error}"))
    }

    fn collect(&mut self, clock: AudioClock, written: i64) -> windows::core::Result<()> {
        unsafe {
            // The shared endpoint buffer is bounded. Leave new packets for the next poll.
            for _ in 0..64 {
                if self.capture.GetNextPacketSize()? == 0 {
                    break;
                }
                let (mut data, mut frames, mut flags, mut tick) = (ptr::null_mut(), 0, 0, 0);
                self.capture.GetBuffer(
                    &mut data,
                    &mut frames,
                    &mut flags,
                    None,
                    Some(&mut tick),
                )?;
                let first_frame = if flags & AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR.0 as u32 == 0 {
                    Some(clock.frame_at(tick as i64))
                } else {
                    self.next_frame
                };
                if let Some(first_frame) = first_frame {
                    let cutoff = written.max(self.next_frame.unwrap_or(first_frame));
                    let skip = cutoff
                        .saturating_sub(first_frame)
                        .clamp(0, i64::from(frames));
                    if skip < i64::from(frames) {
                        let count = (i64::from(frames) - skip) as usize * CHANNELS;
                        let samples =
                            if flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0 || data.is_null() {
                                vec![0; count]
                            } else {
                                let offset = skip as usize * FRAME_BYTES as usize;
                                slice::from_raw_parts(data.add(offset), count * size_of::<i16>())
                                    .chunks_exact(size_of::<i16>())
                                    .map(|sample| i16::from_le_bytes([sample[0], sample[1]]))
                                    .collect()
                            };
                        self.packets.push_back(Packet {
                            first_frame: first_frame + skip,
                            samples,
                        });
                    }
                    self.next_frame = Some(cutoff.max(first_frame + i64::from(frames)));
                }
                self.capture.ReleaseBuffer(frames)?;
            }
        }
        Ok(())
    }
}

impl Drop for AudioInput {
    fn drop(&mut self) {
        let _ = unsafe { self.client.Stop() };
    }
}

pub(super) struct RecordingAudioCapture {
    inputs: Vec<AudioInput>,
    clock: Option<AudioClock>,
    written: i64,
}

impl RecordingAudioCapture {
    pub(super) fn prepare(audio: RecordingAudio) -> Result<Option<Self>, String> {
        if !audio.microphone && !audio.system {
            return Ok(None);
        }
        let mut inputs = Vec::with_capacity(2);
        if audio.microphone {
            inputs.push(AudioInput::open(false, "microphone")?);
        }
        if audio.system {
            inputs.push(AudioInput::open(true, "system audio output")?);
        }
        Ok(Some(Self {
            inputs,
            clock: None,
            written: 0,
        }))
    }

    pub(super) fn start(&mut self) -> Result<(), String> {
        for input in &self.inputs {
            unsafe { input.client.Start() }
                .map_err(|error| format!("Could not start the Windows {}: {error}", input.name))?;
        }
        Ok(())
    }

    pub(super) fn anchor_to_video(&mut self, video_tick: i64, position: Duration) {
        self.clock.get_or_insert(AudioClock {
            video_tick,
            first_frame: frame_count(position),
        });
    }

    pub(super) fn flush(
        &mut self,
        media: &MediaFoundation,
        writer: &IMFSinkWriter,
        stream: u32,
        video_end: Duration,
        finalizing: bool,
    ) -> Result<(), String> {
        let Some(clock) = self.clock else {
            return Ok(());
        };
        for input in &mut self.inputs {
            input
                .collect(clock, self.written)
                .map_err(|error| format!("Could not read the Windows {}: {error}", input.name))?;
        }
        let end = frame_count(if finalizing {
            video_end
        } else {
            video_end.saturating_sub(PACKET_MARGIN)
        });
        while self.written < end {
            let frames = (end - self.written).min(CHUNK_FRAMES as i64) as usize;
            if frames < CHUNK_FRAMES && !finalizing {
                break;
            }
            let mut mixed = [0_i32; CHUNK_FRAMES * CHANNELS];
            let samples = &mut mixed[..frames * CHANNELS];
            for input in &mut self.inputs {
                mix_packets(&mut input.packets, self.written, samples);
            }
            let next = self.written + frames as i64;
            let begin = ticks_at_frame(self.written);
            write_pcm(
                media,
                writer,
                stream,
                samples,
                begin,
                ticks_at_frame(next) - begin,
            )
            .map_err(|error| format!("Could not encode Windows recording audio: {error}"))?;
            self.written = next;
        }
        Ok(())
    }

    pub(super) fn pause(&mut self) -> Result<(), String> {
        self.clock = None;
        for input in &mut self.inputs {
            unsafe { input.client.Stop().and_then(|()| input.client.Reset()) }
                .map_err(|error| format!("Could not pause the Windows {}: {error}", input.name))?;
            input.packets.clear();
            input.next_frame = None;
        }
        Ok(())
    }
}

pub(super) fn add_stream(
    media: &MediaFoundation,
    writer: &IMFSinkWriter,
) -> windows::core::Result<u32> {
    let output = media_type(media, &MFAudioFormat_AAC)?;
    let input = media_type(media, &MFAudioFormat_PCM)?;
    unsafe {
        output.SetUINT32(&MF_MT_AUDIO_AVG_BYTES_PER_SECOND, 24_000)?;
        output.SetUINT32(&MF_MT_AAC_PAYLOAD_TYPE, 0)?;
        input.SetUINT32(&MF_MT_AUDIO_AVG_BYTES_PER_SECOND, SAMPLE_RATE * FRAME_BYTES)?;
        input.SetUINT32(&MF_MT_AUDIO_BLOCK_ALIGNMENT, FRAME_BYTES)?;
        let stream = writer.AddStream(&output)?;
        writer.SetInputMediaType(stream, &input, None)?;
        Ok(stream)
    }
}

fn media_type(media: &MediaFoundation, subtype: &GUID) -> windows::core::Result<IMFMediaType> {
    let mut raw = ptr::null_mut();
    unsafe {
        let media_type: IMFMediaType = (media.create_type)(&mut raw).from_abi(raw)?;
        media_type.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Audio)?;
        media_type.SetGUID(&MF_MT_SUBTYPE, subtype)?;
        media_type.SetUINT32(&MF_MT_AUDIO_NUM_CHANNELS, CHANNELS as u32)?;
        media_type.SetUINT32(&MF_MT_AUDIO_SAMPLES_PER_SECOND, SAMPLE_RATE)?;
        media_type.SetUINT32(&MF_MT_AUDIO_BITS_PER_SAMPLE, 16)?;
        Ok(media_type)
    }
}

fn write_pcm(
    media: &MediaFoundation,
    writer: &IMFSinkWriter,
    stream: u32,
    samples: &[i32],
    timestamp: i64,
    duration: i64,
) -> windows::core::Result<()> {
    let bytes = (samples.len() * size_of::<i16>()) as u32;
    let buffer = media.memory(bytes)?;
    let mut target = ptr::null_mut();
    unsafe {
        buffer.Lock(&mut target, None, None)?;
        // Media Foundation gives the full requested capacity. Write bytewise so
        // the destination does not need to be aligned for i16 access.
        for (out, sample) in slice::from_raw_parts_mut(target, bytes as usize)
            .chunks_exact_mut(size_of::<i16>())
            .zip(samples)
        {
            out.copy_from_slice(
                &((*sample).clamp(i32::from(i16::MIN), i32::from(i16::MAX)) as i16).to_le_bytes(),
            );
        }
        buffer.Unlock()?;
        buffer.SetCurrentLength(bytes)?;
        let sample = media.sample()?;
        sample.AddBuffer(&buffer)?;
        sample.SetSampleTime(timestamp)?;
        sample.SetSampleDuration(duration)?;
        writer.WriteSample(stream, &sample)
    }
}
