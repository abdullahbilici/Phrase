#include "engine/ducking.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <numbers>

namespace phrase {
namespace {

struct DelayLine {
    std::vector<float> data;
    std::size_t cursor{};
    bool full{};

    void prepare(double rate, double ms) {
        data.resize(std::max(1L, std::lround(rate * ms * 0.001)));
    }
    void reset() noexcept {
        full = false;
        cursor = 0;
    }
    float read() const noexcept { return full ? data[cursor] : 0.f; }
    void write(float value) noexcept {
        data[cursor] = value;
        if (++cursor == data.size()) {
            cursor = 0;
            full = true;
        }
    }
    float diffuse(float input, float gain) noexcept {
        const float output = read() - gain * input;
        write(input + gain * output);
        return output;
    }
};

class Reverb final : public Processor {
    const bool hall;
    double rate{};
    std::array<DelayLine, 8> lines;
    std::array<DelayLine, 4> diffusers;
    std::array<float, 8> feedback{}, filtered{};
    float lastDecay{}, lastDamping{}, pole{};

public:
    explicit Reverb(bool large) : hall(large) {}

    void prepare(double sampleRate, std::size_t) override {
        rate = sampleRate;
        constexpr double roomTimes[]{6.7, 8.9, 11.3, 13.9, 15.7, 19.1, 21.7, 24.3};
        constexpr double hallTimes[]{23.9, 29.3, 31.7, 37.9, 41.3, 47.9, 53.3, 59.9};
        constexpr double diffusionTimes[]{1.13, 2.47, 3.73, 5.39};
        for (std::size_t i = 0; i < lines.size(); ++i)
            lines[i].prepare(rate, hall ? hallTimes[i] : roomTimes[i]);
        for (std::size_t i = 0; i < diffusers.size(); ++i)
            diffusers[i].prepare(rate, diffusionTimes[i] * (hall ? 2.1 : 1.0));
        lastDecay = lastDamping = -1.f;
        reset();
    }

    void reset() noexcept override {
        for (auto& line : lines) line.reset();
        for (auto& line : diffusers) line.reset();
        filtered.fill(0.f);
    }

    void process(std::span<float> samples, std::span<const float> values) noexcept override {
        const float wet = values[0] * 0.01f;
        if (lastDecay != values[1]) {
            lastDecay = values[1];
            // Each path loses 60 dB over the requested decay time.
            for (std::size_t i = 0; i < lines.size(); ++i)
                feedback[i] = static_cast<float>(std::pow(0.001, lines[i].data.size() / (rate * lastDecay)));
        }
        if (lastDamping != values[2]) {
            lastDamping = values[2];
            const double cutoff = 18000.0 * std::pow(0.05, lastDamping * 0.01);
            pole = static_cast<float>(std::exp(-2.0 * std::numbers::pi * cutoff / rate));
        }
        for (auto& sample : samples) {
            float input = sample;
            for (auto& stage : diffusers)
                input = stage.diffuse(input, hall ? 0.66f : 0.54f);

            float sum = 0.f, reflections = 0.f;
            for (std::size_t i = 0; i < lines.size(); ++i) {
                const float tap = lines[i].read();
                reflections += (i % 2 == 0 ? tap : -tap);
                filtered[i] = tap + pole * (filtered[i] - tap);
                sum += filtered[i];
            }
            // Orthogonal Householder reflection mixes all eight delay paths.
            // Rotate destinations to prevent isolated repeating echoes.
            for (std::size_t i = 0; i < lines.size(); ++i) {
                const float scattering = filtered[(i + 1) % lines.size()] - 0.25f * sum;
                const float injected = (i & 2 ? -input : input) * 0.35355339f;
                lines[i].write(injected + feedback[i] * scattering);
            }
            sample = (1.f - wet) * sample + wet * 0.35355339f * reflections;
        }
    }
};

template<bool hall>
Model reverbModel() {
    return {
        hall ? "hall-reverb" : "room-reverb",
        hall ? "Hall Reverb" : "Room Reverb",
        "reverb",
        {
            {"mix", "Mix", "%", 0, 100, hall ? 24.f : 18.f},
            {"decay", "Decay", "s", 0.2f, 8.f, hall ? 2.8f : 0.75f},
            {"damping", "Damping", "%", 0, 100, hall ? 46.f : 34.f}
        },
        []() -> std::unique_ptr<Processor> { return std::make_unique<Reverb>(hall); }
    };
}

} // namespace

void addReverb(Catalog& catalog) {
    catalog.push_back(reverbModel<false>());
    catalog.push_back(reverbModel<true>());
    auto hall = reverbModel<true>();
    hall.id = "duck-reverb";
    hall.name = "Ducking Reverb";
    hall.create = [] { return std::make_unique<Ducking<Reverb,0>>(true); };
    addDuckingControls(hall);
    catalog.push_back(std::move(hall));
}

} // namespace phrase
