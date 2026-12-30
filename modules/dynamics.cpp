#include "engine/module.hpp"
#include "level.hpp"

#include <cmath>
#include <numbers>

namespace phrase {
namespace {
class NoiseGate final : public Processor {
    float framesPerMs = 0, gain = 0;
    std::size_t remaining = 0;
    bool open = false;
public:
    void prepare(double sampleRate, std::size_t) override {
        framesPerMs = static_cast<float>(sampleRate / 1000);
        reset();
    }

    void reset() noexcept override {
        remaining = 0;
        open = false;
        gain = 0;
    }

    void process(std::span<float> samples, std::span<const float> values) noexcept override {
        const float threshold = gainFromDb(values[0]);
        const float attack = -std::expm1(-1 / (framesPerMs * values[1]));
        const auto hold = static_cast<std::size_t>(std::round(framesPerMs * values[2]));
        const float release = -std::expm1(-1 / (framesPerMs * values[3]));
        for (float& sample : samples) {
            // Once opened, let a decaying note fall another 6 dB before closing.
            const bool above = std::abs(sample) >= (open ? .5f*threshold : threshold);
            if (above || remaining > 0) {
                if (above) { remaining = hold; open = true; }
                else --remaining;
                gain += attack * (1 - gain);
            } else {
                open = false;
                gain -= release * gain;
                if (gain < 1e-8f) gain = 0;
            }
            sample *= gain;
        }
    }
};

class ThreeBandEq final : public Processor {
    float lowRate = 0, upperRate = 0;
    float low = 0, lowAndMid = 0;
public:
    void prepare(double sampleRate, std::size_t) override {
        const double factor = -2 * std::numbers::pi / sampleRate;
        lowRate = static_cast<float>(-std::expm1(factor * 250));
        upperRate = static_cast<float>(-std::expm1(factor * 2500));
        reset();
    }

    void reset() noexcept override { low = lowAndMid = 0; }

    void process(std::span<float> samples, std::span<const float> values) noexcept override {
        const float bass = gainFromDb(values[0]) - 1;
        const float middle = gainFromDb(values[1]) - 1;
        const float treble = gainFromDb(values[2]) - 1;
        for (float& sample : samples) {
            low += lowRate * (sample - low);
            lowAndMid += upperRate * (sample - lowAndMid);
            // Add only the band deltas so a flat EQ passes the input exactly.
            sample += bass * low + middle * (lowAndMid - low) + treble * (sample - lowAndMid);
        }
    }
};
}

void addDynamics(Catalog& catalog) {
    catalog.push_back({"noise-gate", "Noise Gate", "dynamics", {
        {"threshold", "Threshold", "dBFS", -90, 0, -48},
        {"attack", "Attack", "ms", 0.1f, 100, 1},
        {"hold", "Hold", "ms", 0, 500, 40},
        {"release", "Release", "ms", 1, 1000, 80}
    }, []() -> std::unique_ptr<Processor> { return std::make_unique<NoiseGate>(); }});
    catalog.push_back({"three-band-eq", "Three Band EQ", "eq", {
        {"bass", "Bass", "dB", -15, 15, 0},
        {"middle", "Middle", "dB", -15, 15, 0},
        {"treble", "Treble", "dB", -15, 15, 0}
    }, []() -> std::unique_ptr<Processor> { return std::make_unique<ThreeBandEq>(); }});
}
}
