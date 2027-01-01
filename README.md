# Beskar Kraken

A telemetry display and live control deck for the NZXT Kraken Elite. The browser preview simulates telemetry while waiting for NZXT CAM.

## Run locally

With Python 3.10 or later, run `python3 server.py` and open http://localhost:7480. To use the display on a different computer, open the control deck using the server's LAN address. Set the `HOST` and `PORT` environment variables to override the bind address and port.

In NZXT CAM, open Lighting → Kraken Display → Web Integration and paste the URL shown in the control deck. Add `?kraken=1` to open the display directly. Changes in the deck sync to the display while the server is running.

To add a background, select a YouTube video or provide a direct video URL. You can also put an MP4 or WebM in the `media/` directory the server creates and select it in the deck. The server saves your settings to `config.json`.
