# Viewer Page Override

This page override supersedes the generated webinar pattern for the public live viewing page.

## Required Direction

- First viewport must be the actual live viewing experience.
- Primary content is the video player and camera selector, not a landing page or registration flow.
- Mobile camera controls must not cover the player.

## Layout

- Header: live title and current global status.
- Main: 16:9 player with clear empty, offline, and error overlays.
- Camera selector: 2 to 4 camera buttons with online/offline/sync text.
- Player metadata: current camera name and sync status.

## Interaction

- Default to the configured default camera when online.
- If default is offline, select the first online camera.
- Once the user manually chooses a camera, avoid automatic camera switching.
- On camera switch, preserve the current timeline cursor using sync metadata and HLS seekable ranges.
- If a switch fails, keep a clear error state instead of a blank player.
