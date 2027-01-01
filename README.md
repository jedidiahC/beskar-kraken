<h1 align="center">BESKAR // KRAKEN</h1>
<p align="center"><strong>A cinematic telemetry display for the NZXT Kraken Elite.</strong></p>
<p align="center">Live thermals, a local clock, and your own footage on the pump LCD.</p>
<p align="center"><a href="#quick-start">Quick start</a> · <a href="#display-modes">Display modes</a> · <a href="#control-deck">Control deck</a></p>

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/cockpit.webp" alt="Cockpit layout with amber gauges, local time, CPU and GPU temperatures, and RAM usage over a desert sunset"></td>
    <td width="50%"><img src="docs/screenshots/ring.webp" alt="Ring layout with ice-blue gauges and CPU and GPU temperatures at the sides of a monochrome landscape"></td>
  </tr>
  <tr>
    <td align="center"><strong>Cockpit</strong> · Arrakis Spice</td>
    <td align="center"><strong>Ring</strong> · Ibad Blue</td>
  </tr>
</table>

## Quick start

Run the server with **Python 3.10+**. It uses the standard library.

```sh
git clone https://github.com/jedidiahC/beskar-kraken.git
cd beskar-kraken
python3 server.py
```

1. Open `http://localhost:7480` in your browser. If the server is on another machine, use that machine's LAN address in place of `localhost`.
2. In **NZXT CAM → Lighting**, select your Kraken and choose **Web Integration** as the display mode.
3. Open **Custom → Edit**, paste the control deck URL into the field, and click the arrow. [NZXT setup guide](https://developer.nzxt.com/docs/setup/)

Open the URL with `?kraken=1&demo=1` to preview the standalone LCD view in a browser with simulated telemetry.

## Display modes

| Mode | What you see |
| --- | --- |
| **Cockpit** | CPU and GPU readouts across the lower display, with room for the background in the middle |
| **Ring** | CPU and GPU readouts at the sides, framing the background |
| **Minimal** | Large CPU and GPU temperatures and the local clock |
| **Cinema** | Full-screen background with the telemetry overlay hidden |

The telemetry layouts show a 24-hour clock using the device's local time. When running in CAM, the display receives hardware monitoring data for CPU, GPU, memory, and coolant.

## Control deck

![Beskar control deck with a square Kraken preview alongside video framing, loop controls, HUD layouts, and palette controls](docs/screenshots/control-deck.webp)

<details>
<summary>See the compact editor</summary>

<p><img src="docs/screenshots/compact-deck.webp" width="390" alt="Narrow control deck with a compact live preview and shortcuts above the background controls"></p>
</details>

The control deck lets you change palettes, layout, and video framing while the display is running. It uses simulated telemetry when opened outside CAM, so you can try the layouts before connecting the cooler. In narrow windows, the preview shrinks and shortcuts jump directly to Background, Display, or Setup.

For a background, use a YouTube URL, a direct video URL, or drop an MP4 or WebM into the server's `media/` directory. The deck can crop, zoom, and loop a chosen section. It saves settings to `config.json` and syncs changes to the display. Set `HOST` or `PORT` before starting the server to change the bind address or port.

*Screenshots show simulated telemetry and a generated desert backdrop.*
