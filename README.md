# Phrase

Phrase is a desktop guitar app with three workspaces. Play over a backing track in **Jam**, build a tone in **Rig**, and edit a recording in **Studio**. Phrase saves the dry guitar signal before effects, so you can change the amp and pedals after recording.

[Build and install](#build-and-install) · [Connect a guitar](#connect-a-guitar) · [Record and mix](#record-and-mix) · [Shortcuts](#shortcuts) · [Library and backups](#library-and-backups) · [Troubleshooting](#troubleshooting)

## Build and install

There are no published GitHub releases. Build on the operating system where you want to run Phrase. You need **Node.js 24**, npm, **CMake 3.22+** and a C++20 compiler. The first build downloads JUCE, NeuralAmpModelerCore, Eigen, Electron and JavaScript dependencies.

| Target | Prerequisites | Install your local package |
| --- | --- | --- |
| macOS, Apple silicon | Xcode Command Line Tools | Open the `.dmg` and drag Phrase to Applications. |
| Windows x64 | Visual Studio 2022 with **Desktop development with C++** | Run the `.exe` installer. |
| Linux x64, Ubuntu 24.04 | `sudo apt install build-essential libasound2-dev pkg-config` | Mark the `.AppImage` executable and launch it. |

From the repository root, run these commands. On Windows, add `-A x64` to the first command.

```sh
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release -DPHRASE_LIVE=ON -DBUILD_TESTING=ON
cmake --build build --config Release --parallel 4
ctest --test-dir build -C Release --output-on-failure
cd desktop
npm ci
npm test
npm start
```

- **Run locally** with `npm start` from `desktop/`. Packaging is optional.
- **Build an installer** with `npm run release` from `desktop/`. Look in `desktop/release/` for the package named `Phrase-<version>-<platform>-<architecture>` with the extension above. Windows and Linux builds are unsigned. The macOS build uses an ad hoc signature and is not notarized.
- **Test** the native engine with CTest and the desktop code with `npm test`. On macOS, `npm run build` followed by `PHRASE_DEV=1 npm run smoke` opens Electron with a temporary profile and muted output. Check real device routing and latency separately.

## Connect a guitar

1. Plug into the instrument or Hi-Z input of an audio interface. Connect wired headphones to the same interface and lower the listening volume.
2. Open **Audio settings** in the header. Select the device and input channel. Allow microphone access when prompted. These settings apply to every rig.
3. For a silent check, set **Output** to **Meters only** and choose **Start meters**. Play firmly and lower the hardware gain if the input clips.
4. Select your output and choose **Apply devices** if the meters are running. If audio is stopped, choose **Start audio**. Try 48 kHz and a 128-sample buffer if available. Bring the volume up gradually.

With a NUX NGA-8BT over USB, **Dry out · mute direct** uses MIDI to request a dry guitar signal and mute direct monitoring. Other interfaces can skip this option.

## Record and mix

| Workspace | First steps |
| --- | --- |
| **Jam** | Choose a rig and snapshot. Load a backing track or start the metronome. Click **Live pitch** to expand the pitch history. Click **Record** to start and again to stop. The take stays a draft until you name it and choose **Save**. Drag the cursor to overwrite a passage or choose **Create loop** to repeat a section. |
| **Rig** | Connect Guitar In to Output through pedals, an amp and a cabinet. Use Splitter and Mixer for parallel paths. Snapshots share the signal path. Changing an amp or cabinet model resets its parameters across all snapshots. **Save** stores every snapshot and the selected comparison tone. |
| **Studio** | Open a take from **Library**. Compare the recorded tone with **Apply rig** on the dry track. Drag clips to move them, edges to trim and top corners to fade. **Save** stores edits and source references. **Export WAV** writes a stereo mix. |

## Shortcuts

| Workspace | Keys | Action |
| --- | --- | --- |
| Jam | Space | Toggle the last used recorder, metronome or looper. An active take takes priority. |
| Rig | 1–9 / L / X | Choose a snapshot / toggle Live view / swap comparison tones in the editor. |
| Rig editor | Ctrl/Cmd + S / Z / Shift + Z | Save / undo / redo. |
| Studio | Space | Play or stop. During recording, finish the take. |
| Focused Studio track | ← or → / Shift + arrows / Enter | Seek / select a range / split at the cursor. |

## Library and backups

Use the folder button in a library category to find its source directory. Add files and reopen the picker. The active rig and unsaved edits stay in memory.

- **Rigs** use Phrase JSON. Match the filename to the rig ID, for example `clean.json` for `clean`.
- **Backing tracks**, **Recordings** and **Loops** accept mono or stereo WAV. macOS also supports MP3, M4A, AAC, AIF, AIFF, CAF and FLAC through the system converter. Loops are limited to 120 seconds.
- **Amp and cabinet models** load at startup. In Rig, choose **Open models folder**, add trusted mono Neural Amp Modeler captures (`.nam`) or mono cabinet impulse responses (`.wav`, up to two seconds), then restart Phrase.

Save your work, quit Phrase and copy the **whole profile** for backup or migration. Include `Media`, which holds recordings and the library index, and preserve custom model filenames. Back up an existing destination profile before restoring. Recheck the audio devices after moving.

| System | Default profile |
| --- | --- |
| macOS | `~/Library/Application Support/Phrase` |
| Windows | `%APPDATA%\Phrase` |
| Linux | `$XDG_CONFIG_HOME/Phrase` or `~/.config/Phrase` |

## Troubleshooting

- **No sound** — Choose **Rescan**, confirm the input channel and output, then check the Rig connection to Output and muted modules.
- **Double sound** — Turn off hardware direct monitoring while listening through Phrase.
- **Crackles or delay** — Increase the buffer for crackles. For delay, try a smaller stable buffer and wired headphones on the input interface.
- **Missing source** — Reopen the library after adding a file. Check the format and rig ID. For custom models, check the original filename and restart Phrase.
