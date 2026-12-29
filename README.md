# Phrase

Phrase is a desktop guitar app for building tones, playing along with backing tracks, and practicing the parts you want to improve. Record once, then change the amp, pedals, or cabinet without playing the take again.

**[Download Phrase v2.0.0](https://github.com/abdullahbilici/Phrase/releases/latest)** · [Connect your guitar](#connect-your-guitar) · [Build from source](#build-from-source)

![Rig editor showing an overdrive split into parallel chorus and tape delay paths before the amp and cabinet](assets/rig.webp)

## Downloads

Choose the file for your computer on the [releases page](https://github.com/abdullahbilici/Phrase/releases/latest).

| Platform | File | Installation |
| --- | --- | --- |
| macOS · Apple silicon | `Phrase-2.0.0-macos-arm64.dmg` | Open the disk image and drag Phrase to Applications. |
| Windows · x64 | `Phrase-2.0.0-windows-x64.exe` | Run the installer. |
| Linux · x64 | `Phrase-2.0.0-linux-x64.AppImage` | Mark the file as executable, then launch it. |

The Windows installer and Linux AppImage are unsigned. The macOS app is ad hoc signed and has not been notarized. Your operating system may show a warning.

## Connect your guitar

1. Plug your guitar into the **Instrument / Hi-Z** input on an audio interface. For low latency, connect wired headphones or speakers to the same interface. Start with the output volume low.
2. Open **Audio settings** in the header. Select the interface, the channel your guitar uses, and the output. Allow microphone access when prompted. This permission also covers external audio inputs.
3. Try **48 kHz** and a **128-sample buffer** if supported. Choose **Start meters** to check the input silently or **Start audio** to hear the rig. If you hear crackles, increase the buffer. If you hear two guitar signals, turn off direct monitoring on the interface.

**NUX NGA-8BT** users can connect over USB and enable **Dry out · mute direct**. Phrase uses MIDI to request the dry guitar signal and mute the direct sound. It tries to restore the previous settings when you stop audio. Other interfaces work without this option.

## From a riff to a recording

- **Rig** — Wire pedals in series or parallel, switch snapshots, and try Neural Amp Modeler captures or cabinet impulse responses.
- **Jam** — Play over a backing track, loop a section, and watch live pitch. Stop keeps a draft. Save adds it to your library.
- **Practice** — Follow a target, check a bend, or extract notes from a recording. A clean, single-note line gives the most reliable results.
- **Studio** — Phrase rebuilds your tone from the dry guitar, rig snapshot, input gain, and changes made during the take. Save keeps edits and references to the source audio. Keep those files and any custom models available. Export WAV writes the stereo mix.
- **Tools** — Tune your guitar, look up chords, and explore scale positions on the fretboard.

| Jam | Tools |
| --- | --- |
| ![Jam with rig snapshots, pitch history, and recording controls](assets/jam.webp) | ![Fretboard showing the A major scale by interval](assets/tools.webp) |

## Build from source

Use a C++20 toolchain, CMake 3.22 or newer, Node.js 24, and npm. The first build downloads JUCE, NeuralAmpModelerCore, Eigen, Electron, and JavaScript dependencies. Use Xcode Command Line Tools on macOS or Visual Studio 2022 x64 with the **Desktop development with C++** workload on Windows. On Ubuntu, install `build-essential`, `libasound2-dev` and `pkg-config`.

Start in the repository root on the target platform. On Windows, add `-A x64` to the first command.

```sh
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release -DPHRASE_LIVE=ON -DBUILD_TESTING=ON
cmake --build build --config Release --parallel 4
ctest --test-dir build -C Release --output-on-failure
cd desktop
npm ci
npm test
npm run release
```

Run `npm start` in `desktop/` for development. Release artifacts go to `desktop/release/`.

**Test coverage.** Automated tests use synthetic audio. The macOS desktop smoke test runs with a temporary profile and muted output. Real interface latency, driver behavior, device permissions, and NUX routing require hardware checks on each platform. Backing track import supports WAV on all platforms. macOS also accepts compressed formats through `afconvert`.
