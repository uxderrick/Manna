//! Continuous linear interpolation with an integer phase shared across callbacks.
use crate::AudioError;

pub(crate) struct StreamingResampler {
    from_rate: u32,
    to_rate: u32,
    phase: u64,
    previous: Option<i16>,
}

impl StreamingResampler {
    pub(crate) fn new(from_rate: u32, to_rate: u32) -> Result<Self, AudioError> {
        if from_rate == 0 || to_rate == 0 {
            return Err(AudioError::StreamError(
                "Audio sample rates must be positive".into(),
            ));
        }
        Ok(Self {
            from_rate,
            to_rate,
            phase: 0,
            previous: None,
        })
    }

    #[expect(
        clippy::cast_possible_wrap,
        reason = "phase is at most the positive u32 target rate during interpolation"
    )]
    #[expect(
        clippy::cast_possible_truncation,
        reason = "weighted average stays between the two i16 endpoints"
    )]
    pub(crate) fn process(&mut self, input: Vec<i16>) -> Vec<i16> {
        if self.from_rate == self.to_rate {
            return input;
        }
        let capacity = input
            .len()
            .saturating_mul(self.to_rate as usize)
            .div_ceil(self.from_rate as usize);
        let mut output = Vec::with_capacity(capacity);
        for current in input {
            if let Some(previous) = self.previous {
                // Wait for the next input sample instead of repeating a callback's last sample.
                while self.phase <= u64::from(self.to_rate) {
                    let fraction = self.phase as i64;
                    let scale = i64::from(self.to_rate);
                    let value = (i64::from(previous) * (scale - fraction)
                        + i64::from(current) * fraction)
                        / scale;
                    // Interpolation stays inside the range of the two i16 endpoints.
                    output.push(value as i16);
                    self.phase += u64::from(self.from_rate);
                }
                self.phase -= u64::from(self.to_rate);
            } else {
                output.push(current);
                self.phase = u64::from(self.from_rate);
            }
            self.previous = Some(current);
        }
        output
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ten_minutes_of_callbacks_keeps_the_exact_audio_clock() {
        for rate in [44100, 48000] {
            let mut r = StreamingResampler::new(rate, 16000).unwrap();
            let mut remaining = rate as usize * 600;
            let mut count = 0;
            while remaining > 0 {
                let size = remaining.min(512);
                count += r.process(vec![100; size]).len();
                remaining -= size;
            }
            assert_eq!(count, 16000 * 600);
        }
    }
    #[test]
    fn rejects_zero_rates() {
        assert!(StreamingResampler::new(0, 16000).is_err());
        assert!(StreamingResampler::new(48000, 0).is_err());
    }
    #[test]
    fn passthrough_and_empty_input_are_exact() {
        let mut r = StreamingResampler::new(16000, 16000).unwrap();
        assert_eq!(
            r.process(vec![i16::MIN, 0, i16::MAX]),
            vec![i16::MIN, 0, i16::MAX]
        );
        assert!(r.process(vec![]).is_empty());
    }
    #[test]
    fn variable_callbacks_match_one_buffer_for_up_and_down_sampling() {
        for (from, to) in [(44100, 16000), (48000, 16000), (8000, 16000)] {
            let input: Vec<_> = (0..10000)
                .map(|i| if i % 3 == 0 { i16::MIN } else { i16::MAX })
                .collect();
            let expected = StreamingResampler::new(from, to)
                .unwrap()
                .process(input.clone());
            let mut r = StreamingResampler::new(from, to).unwrap();
            let mut output = Vec::new();
            let mut start = 0;
            for size in [1, 511, 127, 1024].into_iter().cycle() {
                if start == input.len() {
                    break;
                }
                let end = (start + size).min(input.len());
                output.extend(r.process(input[start..end].to_vec()));
                assert!(r.process(vec![]).is_empty());
                start = end;
            }
            assert_eq!(output, expected);
            let ideal = input.len() * to as usize / from as usize;
            assert!(output.len().abs_diff(ideal) <= 2);
        }
    }
}
