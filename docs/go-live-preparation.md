# Go Live preparation

Scripture and song slides are prepared in the output window while they are in Preview. The Preview status is **Preparing…**, **Ready**, or **Couldn’t prepare** with Retry. Clicking Go Live during preparation queues that selection. Changing Preview or replacing/hiding live content cancels the queued take.

## How it works

- The operator bridge creates the main output hidden, discovers an existing alternate output, and sends each its effective theme and Preview content. It does not show or move the projector during preparation.
- Each output loads fonts for the actual text, images, and the first silent video frame, then renders an offscreen canvas. It acknowledges the request only after rendering finishes.
- The operator waits for every required output. Request IDs reject stale acknowledgements. An output reload resends the current request. Missing output acknowledgements time out after 15 seconds; asset preparation times out after 12 seconds.
- Go Live transfers the prepared frame to the live renderer. A cold direct-live update also waits for preparation, keeping the current frame on failure. Hide and YouTube updates retain their immediate paths.
- The cache holds two staged frames per output, plus the live frame. Replaced frames release their canvases and owned video decoders. Matching live video loops continue across verse changes; their text layer is prepared once.

Hidden NDI outputs stay hidden. For HDMI, Go Live shows a hidden prepared main output on the selected monitor. YouTube remains network-dependent; this feature does not label a YouTube stream playback-ready.

## Verification

Automated coverage includes multi-output readiness, early takes, selection/theme/background/translation changes, reloads, failures, deadlines, cancellation, memory bounds, video ownership, and actual font/image/video loading.

Run `bun run test:run` and `bun run build:typed`. Lint the changed files with ESLint. The browser fixture used for visual checks lives in the ignored `artifacts` folder.

Desktop test, when a restart is allowed:

1. Select a scripture with an image background and wait for Ready.
2. Click Go Live and confirm the projector shows the prepared slide.
3. Select a video background, then take another verse with that same background; confirm the loop continues.
4. Click Go Live during Preparing, then select a different verse; confirm the earlier selection does not appear.
5. Test the alternate output and NDI, if used. Compare `[BROADCAST-PREPARATION]` and `[BROADCAST-TIMING]` logs with visible HDMI behavior.

Browser and automated checks do not measure the LED processor, HDMI path, projector, or native hidden-window scheduling. Actual display latency must be checked on that equipment.
