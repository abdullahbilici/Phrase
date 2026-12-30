#include "engine/module.hpp"
#include <algorithm>
#include <array>
#include <cmath>
#include <numbers>

namespace phrase {
namespace {
constexpr double tau = 2 * std::numbers::pi;

class Sweep : public Processor {
    double phase{};
protected:
    double rate{}, smoothing{};
    bool fresh = true;
    double lfo(double hz) noexcept {
        const double wave = std::sin(phase);
        phase += tau * hz / rate;
        if (phase >= tau) phase -= tau;
        return wave;
    }
    void follow(double& v, double to) const noexcept {
        v = fresh ? to : v + smoothing * (to - v);
    }
public:
    void prepare(double sampleRate, std::size_t) override {
        rate = sampleRate;
        smoothing = -std::expm1(-1 / (.005 * rate));
        reset();
    }
    void reset() noexcept override { phase = 0; fresh = true; }
};

class Phaser final : public Sweep {
    std::array<double, 4> state{};
    double feedback{}, regen{}, center{}, depth{}, mix{};
public:
    void reset() noexcept override {
        Sweep::reset();
        state.fill(0);
        feedback = 0;
    }
    void process(std::span<float> samples, std::span<const float> p) noexcept override {
        for (float& x : samples) {
            follow(center, p[1]);
            follow(depth, p[2] * .01);
            follow(regen, p[3] * .01);
            follow(mix, p[4] * .01);
            fresh = false;
            const double freq = center * std::exp2(2 * depth * lfo(p[0]));
            const double g = std::tan(std::numbers::pi * freq / rate);
            const double a = (g - 1) / (g + 1);
            const double b = std::sqrt(1 - a*a);
            // Lossless scattering keeps each stage energy preserving even
            // under automation. Four stages give two cancellation notches.
            double wet = (1 - std::abs(regen)) * x + regen * feedback;
            for (auto& z : state) {
                const double out = a * wet + b * z;
                z = b * wet - a * z;
                wet = out;
            }
            feedback = wet;
            x = float(std::lerp(double(x), wet, mix));
        }
    }
};

template<bool vibrato>
class MovingTap final : public Sweep {
    std::vector<float> line;
    std::size_t head{}, valid{}, center{};
    double feedback{}, filter{}, width{}, offset{}, regen{}, mix{}, motion{};
    double excursion{};
    float back(std::size_t distance) const noexcept {
        if (distance > valid) return 0;
        return line[head >= distance ? head - distance : head + line.size() - distance];
    }
    // Third-order Lagrange interpolation over the central interval.
    double read(double delay) const noexcept {
        const auto n = static_cast<std::size_t>(delay);
        const double t = delay - n;
        const double a = back(n-1), b = back(n), c = back(n+1), d = back(n+2);
        return b + t * ((c-b) + (t-1)*(.5*(c-2*b+a) + (t+1)*(d-3*c+3*b-a)/6));
    }
public:
    void prepare(double sampleRate, std::size_t block) override {
        Sweep::prepare(sampleRate, block);
        center = std::lround(.003 * rate);
        line.resize(std::size_t(.008 * rate) + 4);
        filter = -std::expm1(-tau * 6500 / rate);
        motion = -std::expm1(-1 / (.045 * rate));
    }
    bool trackDuringBypass() const noexcept override { return vibrato; }
    std::size_t latencySamples() const noexcept override { return vibrato ? center : 0; }
    void reset() noexcept override {
        Sweep::reset();
        valid = head = 0;
        feedback = 0;
    }
    void process(std::span<float> samples, std::span<const float> p) noexcept override {
        // Pitch ratio = 1 - d(delay)/dt. Scale the excursion inversely
        // with rate so that the positive peak stays calibrated in cents.
        const double ratio = vibrato ? std::expm1(std::numbers::ln2 * p[1] / 1200) : 0;
        const double target = vibrato
            ? rate * ratio / (tau * p[0])
            : rate * p[1] * .001;
        for (float& x : samples) {
            const double wave = lfo(p[0]);
            if constexpr (vibrato) {
                // An amplitude ramp alone lets the old excursion multiply the
                // new LFO speed. Bound the actual tap velocity instead. Retain
                // enough slope during depth reductions to return to center.
                if (fresh) excursion = 0;
                const double slope = std::max(ratio, std::abs(excursion)*motion*.5);
                const double error = wave*target - excursion;
                excursion += std::clamp(error, -slope, slope);
                line[head] = x;
                x = float(read(center - excursion));
            } else {
                offset = fresh ? target : offset + motion * (target - offset);
                follow(width, p[2] * .009);
                follow(regen, p[3] * .01);
                follow(mix, p[4] * .01);
                const double wet = read(offset * (1 + width * wave));
                feedback += filter * (wet - feedback);
                // Central cubic weights have absolute sum <= 1.25.
                // At +/-70% regeneration the loop contracts even at half taps.
                line[head] = float((1-std::abs(regen))*x + regen * feedback);
                x = float(std::lerp(double(x), wet, mix));
            }
            fresh = false;
            if (valid < line.size()) ++valid;
            if (++head == line.size()) head = 0;
        }
    }
};

class HarmonicTremolo final : public Sweep {
    double memory{}, cutoff{}, depth{};
public:
    void reset() noexcept override {
        Sweep::reset();
        memory = 0;
    }
    void process(std::span<float> samples, std::span<const float> p) noexcept override {
        const double g = std::tan(std::numbers::pi * p[2] / rate);
        for (float& x : samples) {
            follow(cutoff, g/(1+g));
            follow(depth, p[1] * .01);
            fresh = false;
            const double delta = (x-memory)*cutoff;
            const double low = memory + delta;
            memory = low + delta;
            // Complementary bands, opposite envelopes. At zero depth the
            // crossover cancels exactly and the output is the input.
            x = float(x * (1 - .5*depth) + .5*depth*lfo(p[0])*(2*low-x));
        }
    }
};

template<class T> std::unique_ptr<Processor> make() { return std::make_unique<T>(); }
}

void addSweep(Catalog& models) {
    models.push_back({"phaser", "Phaser", "modulation", {
        {"rate", "Rate", "Hz", .05f, 8, .45f},
        {"center", "Center", "Hz", 200, 1800, 740},
        {"depth", "Depth", "%", 0, 100, 78},
        {"feedback", "Feedback", "%", -75, 75, 15},
        {"mix", "Mix", "%", 0, 100, 50}
    }, make<Phaser>});
    models.push_back({"flanger", "Flanger", "modulation", {
        {"rate", "Rate", "Hz", .05f, 5, .25f},
        {"delay", "Delay", "ms", .6f, 4, 2},
        {"depth", "Depth", "%", 0, 100, 75},
        {"feedback", "Feedback", "%", -70, 70, 25},
        {"mix", "Mix", "%", 0, 100, 50}
    }, make<MovingTap<false>>});
    models.push_back({"vibrato", "Vibrato", "modulation", {
        {"rate", "Rate", "Hz", 2, 10, 5},
        {"depth", "Depth", "ct", 0, 60, 22}
    }, make<MovingTap<true>>});
    models.push_back({"harmonic-tremolo", "Harmonic Tremolo", "modulation", {
        {"rate", "Rate", "Hz", .1f, 12, 4},
        {"depth", "Depth", "%", 0, 100, 72},
        {"split", "Crossover", "Hz", 180, 2400, 600}
    }, make<HarmonicTremolo>});
}
}
