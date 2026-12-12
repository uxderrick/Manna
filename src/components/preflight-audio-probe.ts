import { invoke } from "@tauri-apps/api/core"

type Check = { status: "pass" | "warning" | "fail"; detail: string }
type InputProbe = { deviceName: string; peakRms: number | null }

function soundCheck(peak: number | null): Check {
  if (peak === null) {
    return { status: "warning", detail: "No audio received. Check the input." }
  }
  const level =
    peak > 0 ? `${(20 * Math.log10(peak)).toFixed(1)} dBFS` : "silent"
  if (peak < 0.005) {
    return {
      status: "warning",
      detail: `No signal detected (peak ${level}). Check mic/console.`,
    }
  }
  if (peak < 0.02) {
    return {
      status: "warning",
      detail: `Low signal (peak ${level}). Raise input gain.`,
    }
  }
  return { status: "pass", detail: `Live signal detected (peak ${level}).` }
}

export async function probeAudioLevel(
  deviceId: string | null,
  gain: number
): Promise<{ input: Check; sound: Check }> {
  try {
    const { deviceName, peakRms } = await invoke<InputProbe>(
      "probe_audio_input",
      {
        deviceId,
        gain,
      }
    )
    const name = deviceName || "Unknown microphone"
    const fallback = deviceId && deviceId !== deviceName
    return {
      input: fallback
        ? {
            status: "warning",
            detail: `${deviceId} unavailable. Using ${name}.`,
          }
        : { status: "pass", detail: name },
      sound: soundCheck(peakRms),
    }
  } catch (error) {
    return {
      input: { status: "fail", detail: `Cannot open microphone. ${error}` },
      sound: { status: "warning", detail: "Sound check unavailable." },
    }
  }
}
