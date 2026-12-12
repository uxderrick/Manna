use std::time::{SystemTime, UNIX_EPOCH};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{SampleFormat, Stream, StreamConfig};
use crossbeam_channel::{Receiver, Sender};

use crate::error::AudioError;
use crate::resampler::StreamingResampler;
use crate::types::{AudioConfig, AudioFrame};

/// Holds a live audio capture stream.
/// Dropping this struct (or calling `stop`) will end the capture.
pub struct AudioCapture {
    stream: Stream,
    device_name: String,
    errors: Receiver<cpal::StreamError>,
}

impl std::fmt::Debug for AudioCapture {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AudioCapture").finish_non_exhaustive()
    }
}

impl AudioCapture {
    /// Name of the input that supplied this stream, including any fallback.
    pub fn device_name(&self) -> &str {
        &self.device_name
    }

    /// Read a device failure from the real-time callback without blocking it.
    pub fn take_error(&self) -> Option<String> {
        self.errors.try_recv().ok().map(|error| error.to_string())
    }

    /// Stop the audio capture, consuming the struct.
    pub fn stop(self) {
        drop(self.stream);
    }
}

/// Start capturing audio from the given device (or default) and send frames
/// through the provided crossbeam sender.
///
/// Audio is converted to mono 16-bit PCM at 16 kHz, with the specified gain
/// applied.
#[expect(
    clippy::too_many_lines,
    reason = "audio setup is inherently sequential with many format branches"
)]
#[expect(
    clippy::needless_pass_by_value,
    reason = "config fields are read and sender is cloned into closures"
)]
pub fn start(config: AudioConfig, sender: Sender<AudioFrame>) -> Result<AudioCapture, AudioError> {
    let host = cpal::default_host();

    // Select the device
    log::info!("[AUDIO] Requested device_id: {:?}", &config.device_id);

    let device = match &config.device_id {
        Some(id) if !id.is_empty() => {
            let mut found = None;
            let input_devices = host.input_devices().map_err(|e| {
                AudioError::StreamError(format!("Failed to enumerate devices: {e}"))
            })?;
            for d in input_devices {
                if let Ok(name) = d.name() {
                    log::info!("[AUDIO]   Available device: '{name}'");
                    if name == *id {
                        log::info!("[AUDIO]   ✓ MATCH: '{name}'");
                        found = Some(d);
                        break;
                    }
                }
            }
            if let Some(d) = found {
                log::info!("[AUDIO] Using requested device: '{id}'");
                d
            } else {
                log::warn!("[AUDIO] Device '{id}' not found! Falling back to default.");
                host.default_input_device()
                    .ok_or(AudioError::NoInputDevices)?
            }
        }
        _ => {
            let d = host
                .default_input_device()
                .ok_or(AudioError::NoInputDevices)?;
            log::info!(
                "[AUDIO] Using default device: '{}'",
                &d.name().unwrap_or_default()
            );
            d
        }
    };

    let supported_config = device
        .default_input_config()
        .map_err(|e| AudioError::StreamError(format!("Failed to get default input config: {e}")))?;

    let source_sample_rate = supported_config.sample_rate().0;
    let source_channels = supported_config.channels() as usize;
    let sample_format = supported_config.sample_format();

    let target_sample_rate: u32 = 16_000;
    let gain = config.gain;
    if source_channels == 0 {
        return Err(AudioError::StreamError(
            "Audio input has no channels".into(),
        ));
    }
    let resampler = StreamingResampler::new(source_sample_rate, target_sample_rate)?;
    let device_name = device.name().unwrap_or_default();
    log::info!("[AUDIO] Resolved input: device={device_name:?}, source_rate={source_sample_rate}, channels={source_channels}, target_rate={target_sample_rate}");

    let stream_config: StreamConfig = supported_config.into();

    let (error_tx, errors) = crossbeam_channel::bounded(1);
    let err_fn = stream_error_handler(error_tx);

    let stream = match sample_format {
        SampleFormat::I16 => {
            let sender = sender.clone();
            let mut resampler = resampler;
            device.build_input_stream(
                &stream_config,
                move |data: &[i16], _: &cpal::InputCallbackInfo| {
                    process_and_send(data, source_channels, gain, &sender, &mut resampler);
                },
                err_fn,
                None,
            )
        }
        SampleFormat::F32 => {
            let sender = sender.clone();
            let mut resampler = resampler;
            device.build_input_stream(
                &stream_config,
                move |data: &[f32], _: &cpal::InputCallbackInfo| {
                    // Convert f32 -> i16
                    #[expect(
                        clippy::cast_possible_truncation,
                        reason = "clamped f32 to i16 range is intentional for audio conversion"
                    )]
                    let i16_data: Vec<i16> = data
                        .iter()
                        .map(|&s| {
                            let clamped = s.clamp(-1.0, 1.0);
                            (clamped * f32::from(i16::MAX)) as i16
                        })
                        .collect();
                    process_and_send(&i16_data, source_channels, gain, &sender, &mut resampler);
                },
                err_fn,
                None,
            )
        }
        SampleFormat::U16 => {
            let sender = sender.clone();
            let mut resampler = resampler;
            device.build_input_stream(
                &stream_config,
                move |data: &[u16], _: &cpal::InputCallbackInfo| {
                    // Convert u16 -> i16 (u16 midpoint is 32768)
                    #[expect(
                        clippy::cast_possible_truncation,
                        reason = "u16-to-i16 offset conversion is intentional for audio"
                    )]
                    let i16_data: Vec<i16> = data
                        .iter()
                        .map(|&s| (i32::from(s) - 32768) as i16)
                        .collect();
                    process_and_send(&i16_data, source_channels, gain, &sender, &mut resampler);
                },
                err_fn,
                None,
            )
        }
        _ => {
            return Err(AudioError::StreamError(format!(
                "Unsupported sample format: {sample_format:?}"
            )));
        }
    }
    .map_err(|e| AudioError::StreamError(format!("Failed to build input stream: {e}")))?;

    stream
        .play()
        .map_err(|e| AudioError::StreamError(format!("Failed to start stream: {e}")))?;

    Ok(AudioCapture {
        stream,
        device_name,
        errors,
    })
}

fn stream_error_handler(
    sender: Sender<cpal::StreamError>,
) -> impl FnMut(cpal::StreamError) + Send + 'static {
    move |error| {
        log::error!("Audio stream error: {error}");
        let _ = sender.try_send(error);
    }
}

/// Downmix to mono, apply gain, resample to target rate, and send as `AudioFrame`.
#[expect(
    clippy::cast_possible_truncation,
    reason = "audio sample conversions are intentionally truncating"
)]
#[expect(clippy::cast_possible_wrap, reason = "channel count fits in i32")]
fn process_and_send(
    samples: &[i16],
    source_channels: usize,
    gain: f32,
    sender: &Sender<AudioFrame>,
    resampler: &mut StreamingResampler,
) {
    if samples.is_empty() {
        return;
    }

    // Step 1: Downmix to mono by averaging channels
    let mono: Vec<i16> = samples
        .chunks(source_channels)
        .map(|frame| {
            let sum: i32 = frame.iter().map(|&s| i32::from(s)).sum();
            (sum / source_channels as i32) as i16
        })
        .collect();

    // Step 2: Apply gain
    let gained: Vec<i16> = mono
        .iter()
        .map(|&s| {
            let amplified = (f32::from(s) * gain) as i32;
            amplified.clamp(i32::from(i16::MIN), i32::from(i16::MAX)) as i16
        })
        .collect();

    // Step 3: Resample to target rate (simple linear interpolation)
    let output_pcm = resampler.process(gained);
    if output_pcm.is_empty() {
        return;
    }

    let timestamp_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;

    let frame = AudioFrame {
        samples: output_pcm,
        timestamp_ms,
    };

    // Best-effort send; if the receiver is gone, just drop the frame.
    let _ = sender.try_send(frame);
}

#[cfg(test)]
mod recovery_tests {
    use super::*;

    #[test]
    fn stream_errors_reach_the_capture_owner_without_blocking_audio_callbacks() {
        let (tx, rx) = crossbeam_channel::bounded(1);
        let mut report = stream_error_handler(tx);
        report(cpal::StreamError::DeviceNotAvailable);
        report(cpal::StreamError::DeviceNotAvailable);
        assert!(matches!(
            rx.try_recv(),
            Ok(cpal::StreamError::DeviceNotAvailable)
        ));
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn captured_speech_and_silence_reach_the_pipeline_as_mono_16khz_frames() {
        let (tx, rx) = crossbeam_channel::bounded(8);
        let mut resampler = StreamingResampler::new(48000, 16000).unwrap();
        let stereo_speech: Vec<i16> = (0..960)
            .flat_map(|i| {
                let sample = if i % 32 < 16 { 4000 } else { -4000 };
                [sample, sample]
            })
            .collect();
        process_and_send(&stereo_speech, 2, 1.5, &tx, &mut resampler);
        let voiced = rx.recv().unwrap();
        assert_eq!(voiced.samples.len(), 320);
        assert!(crate::meter::compute_level(&voiced.samples).rms > 0.1);
        process_and_send(&vec![0; 1920], 2, 1.5, &tx, &mut resampler);
        let silence = rx.recv().unwrap();
        assert_eq!(silence.samples.len(), 320);
        assert_eq!(crate::meter::compute_level(&silence.samples).rms, 0.0);
        drop(rx);
        process_and_send(&stereo_speech, 2, 1.5, &tx, &mut resampler);
    }
}

#[cfg(test)]
mod resampling_drift_tests {
    use super::*;
    #[test]
    fn callback_rounding_does_not_increase_the_audio_duration() {
        for rate in [44_100, 48_000] {
            let (tx, rx) = crossbeam_channel::unbounded();
            let input = vec![1234; rate as usize * 10];
            let mut resampler = StreamingResampler::new(rate, 16000).unwrap();
            for chunk in input.chunks(512) {
                process_and_send(chunk, 1, 1.0, &tx, &mut resampler);
            }
            drop(tx);
            let count: usize = rx.iter().map(|frame| frame.samples.len()).sum();
            assert_eq!(
                count, 160_000,
                "{rate} Hz callbacks changed the audio clock"
            );
        }
    }
    #[test]
    fn callback_boundaries_do_not_restart_interpolation() {
        let input: Vec<i16> = (0..4096_i16).map(|sample| sample % 257 * 80).collect();
        let expected = StreamingResampler::new(44100, 16000)
            .unwrap()
            .process(input.clone());
        let mut resampler = StreamingResampler::new(44100, 16000).unwrap();
        let (tx, rx) = crossbeam_channel::unbounded();
        for chunk in input.chunks(127) {
            process_and_send(chunk, 1, 1.0, &tx, &mut resampler);
        }
        drop(tx);
        let output: Vec<_> = rx.iter().flat_map(|frame| frame.samples).collect();
        assert_eq!(output, expected);
    }
}
