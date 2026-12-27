#include "../live/pitch.hpp"

#include <iomanip>
#include <iostream>
#include <numbers>
#include <vector>

// Read consecutive (milliseconds, initial MIDI pitch, final MIDI pitch)
// segments. Negative pitch denotes silence. Only measurements leave memory.
int main() {
    int rate, batch;
    if (!(std::cin >> rate >> batch) || (rate != 44100 && rate != 48000 && rate != 96000)
        || (batch != 10 && batch != 350)) return 1;

    phrase::PitchHistory history;
    std::cout << std::setprecision(17);
    std::uint64_t frame = 0;
    const int hop = rate / 100;
    std::vector<float> input(hop);
    auto drain = [&] {
        history.drain(frame, rate, [&](const phrase::PitchReading& p) {
            std::cout << frame << ' ' << p.frame << ' ' << p.hz << ' '
                      << p.level << ' ' << p.confidence << ' ' << p.onset << '\n';
        });
    };

    double phase = 0;
    int ms;
    while (std::cin >> ms) {
        double first, last;
        if (!(std::cin >> first >> last) || ms <= 0 || ms % 10 || ms > 10000) return 2;
        const int count = ms / 10 * hop;
        for (int i = 0; i < count; ++i) {
            float sample = 0;
            if (first >= 0) {
                const double midi = first + (last - first) * i / count;
                const double hz = 440 * std::exp2((midi - 69) / 12);
                phase += 2 * std::numbers::pi * hz / rate;
                sample = float(.2 * std::sin(phase) + .05 * std::sin(2 * phase));
            } else {
                phase = 0;
            }
            input[i % hop] = sample;
            if ((i + 1) % hop == 0) {
                history.push(input, frame, rate);
                frame += hop;
                if (frame % (batch / 10 * hop) == 0) drain();
            }
        }
    }
    drain();
    return std::cin.eof() ? 0 : 3;
}
