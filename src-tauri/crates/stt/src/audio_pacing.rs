//! Real-time PCM send schedule, separate from socket I/O for deterministic tests.
use std::{
    num::NonZeroU32,
    time::{Duration, Instant},
};

// Allow small timer overshoot without accumulating it into every later packet.
const JITTER_TOLERANCE: Duration = Duration::from_millis(20);

pub(crate) struct AudioPacer {
    rate: NonZeroU32,
    next: Option<Instant>,
}
impl AudioPacer {
    pub(crate) fn new(rate: NonZeroU32) -> Self {
        Self { rate, next: None }
    }
    pub(crate) fn deadline(&mut self, now: Instant) -> Instant {
        let due = self
            .next
            .filter(|due| now.saturating_duration_since(*due) <= JITTER_TOLERANCE)
            .unwrap_or(now);
        self.next = Some(due);
        due
    }
    pub(crate) fn sent(&mut self, samples: usize, finished_at: Instant) {
        let duration = Duration::from_micros(
            (samples as u64).saturating_mul(1_000_000) / u64::from(self.rate.get()),
        );
        let due = self.next.unwrap_or(finished_at);
        let scheduled_end = due + duration;
        // Small timer/write overhead stays inside the audio period. A real stall
        // restarts pacing so buffered audio cannot consume old timing credit.
        self.next = Some(
            if finished_at.saturating_duration_since(scheduled_end) > JITTER_TOLERANCE {
                finished_at + duration
            } else {
                scheduled_end
            },
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn pacer() -> AudioPacer {
        AudioPacer::new(NonZeroU32::new(16_000).unwrap())
    }

    #[test]
    fn ten_minutes_of_write_cost_and_timer_jitter_do_not_accumulate_delay() {
        let mut pacer = pacer();
        let start = Instant::now();
        let mut available_at = start;
        let mut largest_lag = Duration::ZERO;
        for chunk in 0..6000_u32 {
            let captured = start + Duration::from_millis(u64::from(chunk) * 100);
            let due = pacer.deadline(available_at.max(captured));
            let sent_at = due.max(captured).max(available_at)
                + Duration::from_millis(u64::from(chunk % 4) + 1);
            largest_lag = largest_lag.max(sent_at.duration_since(captured));
            available_at = sent_at + Duration::from_millis(8);
            pacer.sent(1600, available_at);
        }
        assert!(
            largest_lag <= Duration::from_millis(20),
            "Audio fell behind by {largest_lag:?}"
        );
    }

    #[test]
    fn steady_microphone_input_does_not_fill_the_capture_queue() {
        let mut pacer = pacer();
        let start = Instant::now();
        let mut available_at = start;
        let mut max_queue_frames = 0;
        for chunk in 0..6000_u32 {
            // Ten 10ms callbacks supply each 100ms audio packet.
            let captured = start + Duration::from_millis(u64::from(chunk + 1) * 100);
            let due = pacer.deadline(available_at.max(captured));
            let send_at = due.max(captured).max(available_at) + Duration::from_millis(2);
            let callbacks_arrived = send_at.duration_since(start).as_millis() / 10;
            let callbacks_consumed = u128::from(chunk + 1) * 10;
            max_queue_frames =
                max_queue_frames.max(callbacks_arrived.saturating_sub(callbacks_consumed));
            available_at = send_at + Duration::from_millis(8);
            pacer.sent(1600, available_at);
        }
        assert!(
            max_queue_frames <= 2,
            "Simulated capture queue grew to {max_queue_frames} callbacks"
        );
    }
    #[test]
    fn a_short_final_packet_uses_its_actual_audio_duration() {
        let mut pacer = pacer();
        let start = Instant::now();
        pacer.deadline(start);
        pacer.sent(800, start + Duration::from_millis(4));
        assert_eq!(
            pacer.deadline(start + Duration::from_millis(4)),
            start + Duration::from_millis(50)
        );
    }
    #[test]
    fn write_time_is_inside_the_chunk_period() {
        let start = Instant::now();
        let mut pacer = pacer();
        assert_eq!(pacer.deadline(start), start);
        pacer.sent(1600, start + Duration::from_millis(12));
        assert_eq!(
            pacer.deadline(start + Duration::from_millis(12)),
            start + Duration::from_millis(100)
        );
    }
    #[test]
    fn long_write_stall_does_not_earn_a_catch_up_burst() {
        let start = Instant::now();
        let mut pacer = pacer();
        pacer.deadline(start);
        pacer.sent(1600, start + Duration::from_secs(3));
        let next = pacer.deadline(start + Duration::from_secs(3));
        assert!(next >= start + Duration::from_millis(3100));
    }
    #[test]
    fn idle_input_resumes_without_sending_old_schedule_credit() {
        let start = Instant::now();
        let mut pacer = pacer();
        pacer.deadline(start);
        pacer.sent(1600, start);
        let resumed = start + Duration::from_secs(5);
        assert_eq!(pacer.deadline(resumed), resumed);
        pacer.sent(1600, resumed + Duration::from_millis(4));
        assert_eq!(
            pacer.deadline(resumed + Duration::from_millis(4)),
            resumed + Duration::from_millis(100)
        );
    }
}
