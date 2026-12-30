#include "engine/ducking.hpp"

#include <cmath>
#include <cstdint>
#include <numbers>

namespace phrase {
namespace {
constexpr float maxTimeMs = 2000;

template<bool tape>
class Echo final : public Processor {
    struct Tap {
        float sample{}, timeMs{};
    };
    struct Frame {
        Tap taps[2]{};
        std::uint64_t generation{};
    };
    struct Path {
        float timeMs{}, low{};
    };

    std::vector<Frame> line;
    std::uint64_t generation{};
    std::size_t head{};
    Path paths[2]{};
    unsigned active{};
    double samplesPerMs{};
    float filterRate{}, lastTime{};

    void enqueue(std::size_t index, unsigned path, float sample, float timeMs) noexcept {
        if (sample == 0) return;
        if (index >= line.size()) index -= line.size();
        auto& frame = line[index];
        if (frame.generation != generation) {
            frame = {};
            frame.generation = generation;
        }
        auto& tap = frame.taps[path];
        // A third overlapping period shares a path. Blend rather than stack
        // unbounded edits. Same-period feedback and fractional taps still add.
        if (tap.timeMs && tap.timeMs != timeMs) {
            if (std::abs(sample) > std::abs(tap.sample)) tap.timeMs = timeMs;
            tap.sample = (tap.sample + sample) * 0.5f;
        } else {
            tap.timeMs = timeMs;
            tap.sample += sample;
        }
    }

    void schedule(unsigned path, float sample, float timeMs) noexcept {
        if (sample == 0) return;
        const double delay = samplesPerMs * timeMs;
        const auto whole = static_cast<std::size_t>(delay);
        const float fraction = static_cast<float>(delay - whole);
        enqueue(head + whole, path, sample * (1 - fraction), timeMs);
        enqueue(head + whole + 1, path, sample * fraction, timeMs);
    }

public:
    void prepare(double sampleRate, std::size_t) override {
        samplesPerMs = sampleRate / 1000.0;
        line.resize(static_cast<std::size_t>(std::ceil(maxTimeMs * samplesPerMs)) + 2);
        filterRate = static_cast<float>(-std::expm1(-2 * std::numbers::pi * 3200 / sampleRate));
        reset();
    }

    void reset() noexcept override {
        ++generation;
        head = active = 0;
        lastTime = 0;
        paths[0] = paths[1] = {};
    }

    void process(std::span<float> samples, std::span<const float> values) noexcept override {
        const float timeMs = values[0];
        const float feedback = values[1] / 100;
        const float mix = values[2] / 100;
        // Alternate paths so a new attack and the previous tail can arrive
        // together without sharing tape saturation or feedback timing.
        if (lastTime != timeMs) {
            active ^= 1;
            lastTime = timeMs;
        }

        for (float& dry : samples) {
            auto& frame = line[head];
            float wet = 0;
            for (unsigned i = 0; i < 2; ++i) {
                const Tap tap = frame.generation == generation ? frame.taps[i] : Tap{};
                auto& path = paths[i];
                if (!tap.timeMs && path.low == 0) continue;
                if (tap.timeMs) path.timeMs = tap.timeMs;
                float value = tap.sample;
                if constexpr (tape) {
                    path.low += filterRate * (value - path.low);
                    value = std::tanh(1.5f * path.low) / 1.5f;
                }
                wet += value;
                schedule(i, feedback * value, path.timeMs);
            }
            frame.generation = 0;
            schedule(active, dry, timeMs);
            if (++head == line.size()) head = 0;
            dry = (1 - mix) * dry + mix * wet;
        }
    }
};

template<bool tape>
std::unique_ptr<Processor> makeEcho() {
    return std::make_unique<Echo<tape>>();
}
}

void addEcho(Catalog& catalog) {
    const std::vector<Parameter> controls{
        {"time", "Time", "ms", 1, maxTimeMs, 300, false},
        {"feedback", "Feedback", "%", 0, 95, 35},
        {"mix", "Mix", "%", 0, 100, 25}
    };
    catalog.push_back({"digital-delay", "Digital Delay", "delay", controls, makeEcho<false>});
    catalog.push_back({"tape-delay", "Tape Delay", "delay", controls, makeEcho<true>});
    catalog.push_back({"duck-delay", "Ducking Delay", "delay", controls,
                       [] { return std::make_unique<Ducking<Echo<true>,2>>(); }});
    addDuckingControls(catalog.back());
}
}
