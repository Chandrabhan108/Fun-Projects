# Steve Jobs’ Notes

A minimalist desktop widget for Windows featuring a strict **3-target daily to-do list** and a **mini note taker**, inspired by the editorial monochrome design system of [mohanx.in](https://mohanx.in/).

## Features
- **Daily 3 Targets**: Cap of 3 focused targets per day, each with preset or custom time durations (`15m`, `25m`, `45m`, `1h`, `1.5h`, or custom minutes) and a built-in per-task countdown focus timer with gentle completion chime and desktop notification.
- **Automatic Previous-Day Carryover**: Unfinished targets from previous days automatically roll over into today's open slots (tagged `From yesterday`), with overflow safely queued in a collapsible drawer.
- **Mini Notes Slide**: Smooth sliding second panel with an auto-saving scratchpad, saved note cards, optional color tags, pinning, instant search, inline double-click editing, and one-click copy.
- **Desktop Widget Controls**:
  - **Stick to Screen (ON/OFF)** toggle in the header to pin the widget always-on-top across workspaces.
  - **Lock Position**, **Collapse / Shade Mode**, **Opacity Slider**, **Light & Dark Editorial Themes**, **Corner Docking**, **Launch on Startup**, and **System Tray** integration.
  - Global shortcut: `Ctrl+Shift+J` to show/hide, `Ctrl+Tab` (or `Alt+1` / `Alt+2`) to switch slides.

## Run
- Double-click `Launch Widget.vbs` (starts cleanly without keeping a console window open) or `start.bat`.
- Or run from terminal:
  ```bash
  npm start
  ```
- Run unit tests:
  ```bash
  npm test
  ```
