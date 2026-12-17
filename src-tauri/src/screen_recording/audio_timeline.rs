use std::{collections::VecDeque, time::Duration};

pub(super) const SAMPLE_RATE: u32 = 48_000;
pub(super) const CHANNELS: usize = 2;
pub(super) const FRAME_BYTES: u32 = (CHANNELS * size_of::<i16>()) as u32;
const TICKS_PER_SECOND: i64 = 10_000_000;

pub(super) struct Packet {
    pub(super) first_frame: i64,
    pub(super) samples: Vec<i16>,
}

impl Packet {
    fn end_frame(&self) -> i64 {
        self.first_frame + (self.samples.len() / CHANNELS) as i64
    }
}

#[derive(Clone, Copy)]
pub(super) struct AudioClock {
    pub(super) video_tick: i64,
    pub(super) first_frame: i64,
}

impl AudioClock {
    pub(super) fn frame_at(self, tick: i64) -> i64 {
        let ticks = i128::from(tick) - i128::from(self.video_tick);
        self.first_frame + (ticks * i128::from(SAMPLE_RATE) / i128::from(TICKS_PER_SECOND)) as i64
    }
}

pub(super) fn mix_packets(packets: &mut VecDeque<Packet>, first: i64, output: &mut [i32]) {
    let end = first + (output.len() / CHANNELS) as i64;
    while let Some(packet) = packets.front() {
        if packet.first_frame >= end {
            break;
        }
        let start = first.max(packet.first_frame);
        let stop = end.min(packet.end_frame());
        if start < stop {
            let source = (start - packet.first_frame) as usize * CHANNELS;
            let destination = (start - first) as usize * CHANNELS;
            let len = (stop - start) as usize * CHANNELS;
            for (out, sample) in output[destination..destination + len]
                .iter_mut()
                .zip(&packet.samples[source..source + len])
            {
                *out += i32::from(*sample);
            }
        }
        if packet.end_frame() > end {
            break;
        }
        packets.pop_front();
    }
}

pub(super) fn frame_count(duration: Duration) -> i64 {
    (duration.as_nanos() * u128::from(SAMPLE_RATE) / 1_000_000_000) as i64
}

pub(super) fn ticks_at_frame(frame: i64) -> i64 {
    frame * TICKS_PER_SECOND / i64::from(SAMPLE_RATE)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn separate_sources_keep_their_timing_when_mixed() {
        let microphone = || Packet {
            first_frame: 0,
            samples: vec![10, 11, 20, 21, 30, 31],
        };
        let system = || Packet {
            first_frame: 1,
            samples: vec![100, 101, 200, 201, 300, 301],
        };
        for (sources, expected) in [
            (vec![microphone()], [10, 11, 20, 21, 30, 31, 0, 0]),
            (vec![system()], [0, 0, 100, 101, 200, 201, 300, 301]),
            (
                vec![microphone(), system()],
                [10, 11, 120, 122, 230, 232, 300, 301],
            ),
        ] {
            let mut samples = [0; 4 * CHANNELS];
            for source in sources {
                mix_packets(&mut VecDeque::from([source]), 0, &mut samples);
            }
            assert_eq!(samples, expected);
        }
    }

    #[test]
    fn resume_maps_samples_to_the_end_of_the_previous_segment() {
        let previous_end = frame_count(Duration::from_millis(750));
        let resumed = AudioClock {
            video_tick: ticks_at_frame(frame_count(Duration::from_secs(5))),
            first_frame: previous_end,
        };
        let first_packet = resumed.frame_at(resumed.video_tick - 5000);
        // Only the part after the resumed video frame enters the output.
        let mut input = VecDeque::from([Packet {
            first_frame: first_packet,
            samples: vec![42; 48 * CHANNELS],
        }]);
        let mut output = [0; 32 * CHANNELS];
        mix_packets(&mut input, previous_end, &mut output);
        assert_eq!(previous_end - first_packet, 24);
        assert_eq!(&output[..24 * CHANNELS], &[42; 24 * CHANNELS]);
        assert_eq!(&output[24 * CHANNELS..], &[0; 8 * CHANNELS]);
        assert_eq!(ticks_at_frame(previous_end), 7_500_000);
        assert_eq!(FRAME_BYTES as usize, CHANNELS * size_of::<i16>());
    }
}
