#include "engine/oversample.hpp"
#include "level.hpp"

#include <array>
#include <cmath>
#include <numbers>

namespace phrase {
namespace {

struct LowPass {
    float rate = 0.0f;
    float state = 0.0f;

    void tune(double hz, double sampleRate) noexcept {
        rate = static_cast<float>(-std::expm1(-2.0 * std::numbers::pi * hz / sampleRate));
    }

    float tick(float x) noexcept {
        state += rate * (x - state);
        return state;
    }
};

enum Control : std::size_t { gain, bass, middle, treble, master, count };
using Levels = std::array<float, count>;

template<bool crunch>
class Amp final : public Processor {
    LowPass rumble, coupling, bassBand, lowMidBand, presence;
    Levels level{};
    float smoothing = 0.0f;
    bool fresh = true;

public:
    void prepare(double sampleRate, std::size_t) override {
        rumble.tune(crunch ? 95 : 35, sampleRate);
        coupling.tune(24, sampleRate);
        bassBand.tune(crunch ? 330 : 220, sampleRate);
        lowMidBand.tune(crunch ? 2100 : 1600, sampleRate);
        presence.tune(crunch ? 5800 : 9400, sampleRate);
        smoothing = static_cast<float>(-std::expm1(-1.0 / (0.005 * sampleRate)));
        reset();
    }

    void reset() noexcept override {
        rumble.state = coupling.state = bassBand.state = lowMidBand.state = presence.state = 0;
        fresh = true;
    }

    void process(std::span<float> samples, std::span<const float> values) noexcept override {
        if (samples.empty()) return;
        Levels target;
        for (std::size_t i = 0; i < count; ++i)
            target[i] = gainFromDb(values[i]);
        if (fresh) {
            level = target;
            fresh = false;
        }

        for (auto& sample : samples) {
            for (std::size_t i = 0; i < count; ++i)
                level[i] += smoothing * (target[i] - level[i]);

            float x = (sample - rumble.tick(sample)) * level[gain];
            if constexpr (crunch) {
                // A biased preamp creates even harmonics. Remove DC before the next stage.
                constexpr float bias = 0.18f;
                x = std::tanh(x + bias) - std::tanh(bias);
                x = std::tanh(2.1f * (x - coupling.tick(x)));
            } else {
                // Higher headroom with a gradual transition into compression.
                x /= std::sqrt(1.0f + x * x);
            }

            // The three bands sum to the preamp signal at neutral settings.
            const float low = bassBand.tick(x);
            const float lowMid = lowMidBand.tick(x);
            const float shaped = low * level[bass] + (lowMid - low) * level[middle]
                               + (x - lowMid) * level[treble];
            sample = level[master] * std::tanh(presence.tick(shaped));
        }
    }
};

template<bool crunch>
std::unique_ptr<Processor> createAmp() {
    return std::make_unique<Oversampled<Amp<crunch>>>();
}

std::vector<Parameter> controls(float drive, float output) {
    return {
        {"gain", "Gain", "dB", -12, 36, drive},
        {"bass", "Bass", "dB", -12, 12, 0},
        {"middle", "Middle", "dB", -12, 12, 0},
        {"treble", "Treble", "dB", -12, 12, 0},
        {"master", "Master", "dB", -60, 0, output},
    };
}

} // namespace

void addAmps(Catalog& catalog) {
    catalog.push_back({"clean-amp", "Clean Amp", "amp", controls(6, -6), createAmp<false>});
    catalog.push_back({"crunch-amp", "Crunch Amp", "amp", controls(18, -14), createAmp<true>});
}

} // namespace phrase
