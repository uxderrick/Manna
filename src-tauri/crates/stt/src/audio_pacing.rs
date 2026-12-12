//! Real-time PCM send schedule, separate from socket I/O for deterministic tests.
use std::{
    num::NonZeroU32,
    time::{Duration, Instant},
};

// Recover short scheduling stalls only within the writer's bounded audio window.
pub(crate) const QUEUED_BATCHES: usize = 4;
pub(crate) const BATCH_MS: u64 = 100;
const RECOVERY_WINDOW: Duration = Duration::from_millis((QUEUED_BATCHES as u64 + 1) * BATCH_MS);
const MIN_SPACING: Duration = Duration::from_millis(50);

pub(crate) struct AudioPacer {
    rate: NonZeroU32,
    next: Option<Instant>,
    earliest: Option<Instant>,
}

impl AudioPacer {
    pub(crate) fn new(rate: NonZeroU32) -> Self {
        Self {
            rate,
            next: None,
            earliest: None,
        }
    }

    pub(crate) fn deadline(&mut self, now: Instant) -> Instant {
        let due = self
            .next
            .filter(|due| now.saturating_duration_since(*due) <= RECOVERY_WINDOW)
            .unwrap_or(now);
        self.next = Some(due);
        due.max(self.earliest.unwrap_or(due))
    }

    /// Only combine packets whose scheduled send times have already passed.
    pub(crate) fn extra_batches(&self, now: Instant) -> usize {
        let late = now.saturating_duration_since(self.next.unwrap_or(now));
        if late > RECOVERY_WINDOW {
            return 0;
        }
        usize::try_from(late.as_millis() / u128::from(BATCH_MS))
            .unwrap_or_default()
            .min(QUEUED_BATCHES)
    }

    pub(crate) fn sent(&mut self, samples: usize, started_at: Instant, finished_at: Instant) {
        let duration = Duration::from_micros(
            (samples as u64).saturating_mul(1_000_000) / u64::from(self.rate.get()),
        );
        // The timer itself can wake late, even after deadline() ran.
        let due = self
            .next
            .filter(|due| started_at.saturating_duration_since(*due) <= RECOVERY_WINDOW)
            .unwrap_or(started_at);
        // A long blocked write must not authorize a burst on recovery.
        self.next = Some(
            if finished_at.saturating_duration_since(started_at) > RECOVERY_WINDOW {
                finished_at + duration
            } else {
                due + duration
            },
        );
        self.earliest = Some(started_at + MIN_SPACING);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn pacer() -> AudioPacer {
        AudioPacer::new(NonZeroU32::new(16_000).unwrap())
    }

    #[test]
    fn slow_writer_drains_only_elapsed_audio_without_filling_the_microphone_queue() {
        let mut pacer = pacer();
        let start = Instant::now();
        let mut available = start;
        let mut consumed = 0_u64;
        let mut peak_backlog = 0;
        // Ten minutes of 100 ms packets. Even a 310 ms write can be sustained
        // if already due packets are sent together on the next write.
        while consumed < 6000 {
            let captured = start + Duration::from_millis(consumed * 100);
            let now = available.max(captured);
            let send = pacer.deadline(now).max(now);
            let elapsed_ms = u64::try_from(send.duration_since(start).as_millis()).unwrap();
            let arrived = (elapsed_ms / 100 + 1).min(6000);
            peak_backlog = peak_backlog.max(arrived - consumed);
            let count = (1 + pacer.extra_batches(send) as u64).min(6000 - consumed);
            consumed += count;
            assert!(consumed <= arrived, "sent audio ahead of real time");
            available = send + Duration::from_millis(310);
            pacer.sent(usize::try_from(count).unwrap() * 1600, send, available);
        }
        assert!(peak_backlog <= 4, "backlog grew to {peak_backlog} packets");
    }

    #[test]
    fn intermittent_slow_writes_do_not_accumulate_a_permanent_backlog() {
        let mut pacer = pacer();
        let start = Instant::now();
        let mut available = start;
        let mut worst = Duration::ZERO;
        for packet in 0..6000_u64 {
            let captured = start + Duration::from_millis(packet * 100);
            let now = available.max(captured);
            let send = pacer.deadline(now).max(now);
            worst = worst.max(send.duration_since(captured));
            let write_ms = if packet % 10 == 0 { 155 } else { 8 };
            available = send + Duration::from_millis(write_ms);
            pacer.sent(1600, send, available);
        }
        assert!(worst <= Duration::from_millis(100), "peak delay {worst:?}");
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
            pacer.sent(1600, sent_at, available_at);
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
            pacer.sent(1600, send_at, available_at);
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
        pacer.sent(800, start, start + Duration::from_millis(4));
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
        pacer.sent(1600, start, start + Duration::from_millis(12));
        assert_eq!(
            pacer.deadline(start + Duration::from_millis(12)),
            start + Duration::from_millis(100)
        );
    }
    #[test]
    fn delayed_timer_restarts_without_bursting_after_the_recovery_window() {
        let start = Instant::now();
        let mut pacer = pacer();
        pacer.deadline(start);
        let wake = start + Duration::from_millis(550);
        assert_eq!(pacer.extra_batches(wake), 0);
        pacer.sent(1600, wake, wake);
        assert_eq!(pacer.deadline(wake), wake + Duration::from_millis(100));
    }

    #[test]
    fn long_write_stall_does_not_earn_a_catch_up_burst() {
        let start = Instant::now();
        let mut pacer = pacer();
        pacer.deadline(start);
        pacer.sent(1600, start, start + Duration::from_secs(3));
        let next = pacer.deadline(start + Duration::from_secs(3));
        assert!(next >= start + Duration::from_millis(3100));
    }
    #[test]
    fn idle_input_resumes_without_sending_old_schedule_credit() {
        let start = Instant::now();
        let mut pacer = pacer();
        pacer.deadline(start);
        pacer.sent(1600, start, start);
        let resumed = start + Duration::from_secs(5);
        assert_eq!(pacer.deadline(resumed), resumed);
        pacer.sent(1600, resumed, resumed + Duration::from_millis(4));
        assert_eq!(
            pacer.deadline(resumed + Duration::from_millis(4)),
            resumed + Duration::from_millis(100)
        );
    }
}
