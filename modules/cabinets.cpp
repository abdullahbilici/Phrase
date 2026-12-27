#include "engine/module.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <numbers>

namespace phrase {
namespace {

// A state-variable filter with high-pass, band-pass and low-pass mixing.
// Retuning leaves the integrator state intact across audio blocks.
struct Stage {
    double g{}, damping{}, scale{}, dry{}, band{}, low{};
    double s1{}, s2{};

    void tune(double rate, double hz, double q, double direct, double bp, double lp) noexcept {
        g = std::tan(std::numbers::pi * std::min(hz / rate, 0.45));
        damping = 1.0 / q;
        scale = 1.0 / (1.0 + g * (g + damping));
        dry = direct;
        band = bp;
        low = lp;
    }

    void peak(double rate, double hz, double q, double db) noexcept {
        const double a = std::pow(10.0, db / 40.0);
        tune(rate, hz, q * a, 1.0, (a - 1.0 / a) / q, 0.0);
    }

    double apply(double x) noexcept {
        const double bp = (s1 + g * (x - s2)) * scale;
        const double lp = s2 + g * bp;
        s1 = 2.0 * bp - s1;
        s2 = 2.0 * lp - s2;
        return dry * x + band * bp + low * lp;
    }
};

// Original synthetic voicings, not measured speaker responses.
class Cabinet final : public Processor {
    const bool closedBack;
    double rate = 48000.0;
    std::array<Stage, 7> stages{};
    std::array<float, 3> last{};

public:
    explicit Cabinet(bool closed) : closedBack(closed) {}

    void prepare(double sampleRate, std::size_t) override {
        rate = sampleRate;
        stages[1].peak(rate, closedBack ? 115 : 155, closedBack ? 1.45 : 1.0,
                       closedBack ? 4.0 : 2.5);
        stages[2].peak(rate, closedBack ? 420 : 660, 1.1, closedBack ? -3.5 : -2.0);
        stages[4].peak(rate, closedBack ? 3800 : 3200, 3.0, closedBack ? -4.0 : -2.5);
        last = {};
        reset();
    }

    void reset() noexcept override {
        for (auto& stage : stages)
            stage.s1 = stage.s2 = 0.0;
    }

    void process(std::span<float> samples, std::span<const float> values) noexcept override {
        const std::array<float, 3> controls{values[0], values[1], values[2]};
        if (controls != last) {
            constexpr double q = 0.7071067811865476;
            stages[0].tune(rate, controls[0], q, 1.0, -1.0 / q, -1.0);
            stages[3].peak(rate, closedBack ? 1850 : 2350, 1.25, controls[1]);
            // Two sections form a fourth-order Butterworth treble roll-off.
            stages[5].tune(rate, controls[2], 0.5411961, 0.0, 0.0, 1.0);
            stages[6].tune(rate, controls[2], 1.3065630, 0.0, 0.0, 1.0);
            last = controls;
        }
        for (auto& sample : samples) {
            double x = sample;
            for (auto& stage : stages)
                x = stage.apply(x);
            sample = static_cast<float>(x);
        }
    }
};

template<bool closed>
Model cabinetModel() {
    return {
        closed ? "closed-4x12" : "open-1x12",
        closed ? "Closed 4x12" : "Open 1x12",
        "cabinet",
        {
            {"low-cut", "Low Cut", "Hz", 40, 180, closed ? 65.f : 90.f},
            {"presence", "Presence", "dB", -6, 6, closed ? 3.f : 2.f},
            {"high-cut", "High Cut", "Hz", 2500, 8500, closed ? 4400.f : 5600.f}
        },
        []() -> std::unique_ptr<Processor> { return std::make_unique<Cabinet>(closed); }
    };
}

} // namespace

void addCabinets(Catalog& catalog) {
    catalog.push_back(cabinetModel<false>());
    catalog.push_back(cabinetModel<true>());
}

} // namespace phrase
