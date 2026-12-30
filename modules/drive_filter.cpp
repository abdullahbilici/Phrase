#include "engine/oversample.hpp"

#include <array>
#include <cmath>
#include <numbers>

namespace phrase {
namespace {
double gain(double db) noexcept { return std::exp2(db / 6.020599913279624); }

// Smooth physical control targets at the processing rate. Snap on reset so
// a newly inserted pedal does not sweep in from a previous/default setting.
template<std::size_t N>
struct Controls {
    std::array<double, N> value{};
    double speed{};
    bool initialized{};
    void prepare(double rate) { speed = -std::expm1(-1 / (.004 * rate)); }
    const auto& tick(const std::array<double, N>& target) noexcept {
        if (!initialized) {
            value = target;
            initialized = true;
        } else {
            for (std::size_t i = 0; i < N; ++i)
                value[i] += speed * (target[i] - value[i]);
        }
        return value;
    }
};

// Trapezoidal one-pole. The complementary high-pass has unity Nyquist gain.
struct Pole {
    double state{};
    static double coefficient(double hz, double rate) noexcept {
        const double g = std::tan(std::numbers::pi * hz / rate);
        return g / (1 + g);
    }
    double low(double x, double coeff) noexcept {
        const double v = (x - state) * coeff;
        const double y = state + v;
        state = y + v;
        return y;
    }
};

class CleanBoost final : public Processor {
    Controls<2> controls;
    Pole bass;
    double rate{};
public:
    void prepare(double sr, std::size_t) override {
        rate = sr;
        controls.prepare(sr);
        reset();
    }
    void reset() noexcept override { controls.initialized = false; bass = {}; }
    void process(std::span<float> block, std::span<const float> p) noexcept override {
        const std::array target{gain(p[0]), Pole::coefficient(p[1], rate)};
        for (float& x : block) {
            const auto& [boost, cut] = controls.tick(target);
            x = float((x - bass.low(x, cut)) * boost);
        }
    }
};

// First-order ADAA for the asymmetric transfer
// f(x+b) - f(b), f(x)=x/sqrt(1+x*x). Keep separate input and zero-signal
// histories, otherwise moving the bias produces a transient in silence.
struct Stage {
    double previous{}, root = 1;
    double tick(double x) noexcept {
        const double r = std::sqrt(1 + x*x);
        const double y = (x + previous) / (r + root);
        previous = x;
        root = r;
        return y;
    }
};

template<bool fuzz>
class Saturator final : public Processor {
    Stage first, zero, second;
    Controls<5> controls;
    Pole bass, dc, tone;
    double rate{}, blocker{};
public:
    void prepare(double sr, std::size_t) override {
        rate = sr;
        blocker = Pole::coefficient(22, sr);
        controls.prepare(sr);
        reset();
    }
    void reset() noexcept override {
        controls.initialized = false;
        first = zero = second = {};
        bass = dc = tone = {};
    }
    void process(std::span<float> block, std::span<const float> p) noexcept override {
        const std::array target{
            gain(p[0]), Pole::coefficient(fuzz ? 58 : p[1], rate),
            fuzz ? .018 * p[1] : .32, Pole::coefficient(fuzz ? p[2] : 11000, rate),
            gain(p[fuzz ? 3 : 2])
        };
        for (float& x : block) {
            const auto& [drive, cut, bias, rolloff, level] = controls.tick(target);
            const double ac = x - bass.low(x, cut);
            double distorted = first.tick(drive * ac + bias) - zero.tick(bias);
            if constexpr (fuzz) distorted = second.tick(5 * distorted);
            const double coupled = distorted - dc.low(distorted, blocker);
            x = float(level * tone.low(coupled, rolloff));
        }
    }
};

template<bool automatic>
class Wah final : public Processor {
    Controls<7> controls;
    double rate{}, envelope{}, band{}, low{};
public:
    void prepare(double sr, std::size_t) override {
        rate = sr;
        controls.prepare(sr);
        reset();
    }
    void reset() noexcept override {
        controls.initialized = false;
        envelope = band = low = 0;
    }
    void process(std::span<float> block, std::span<const float> p) noexcept override {
        const auto coeff = [&](double ms) { return -std::expm1(-1000 / (rate * ms)); };
        const std::array target{
            automatic ? gain(p[0]) : .01 * p[0],
            automatic ? coeff(p[1]) : 0., automatic ? coeff(p[2]) : 0.,
            automatic ? .01 * p[3] : 0.,
            1. / p[automatic ? 4 : 1], .01 * p[automatic ? 5 : 2],
            gain(p[automatic ? 6 : 3])
        };
        for (float& x : block) {
            const auto& [input, attack, release, depth, k, mix, level] = controls.tick(target);
            double pos = input;
            if constexpr (automatic) {
                // Rectified detector, soft saturation. Sensitivity affects the
                // detector only. Negative depth reverses the sweep.
                const double peak = std::abs(x) * input;
                envelope += (peak - envelope) * (peak > envelope ? attack : release);
                pos = .5 + depth * (envelope / (1 + envelope) - .5);
            }
            // Trapezoidal state-variable bandpass with resonance-normalized
            // peak gain. Position moves in octaves, with 750 Hz at halfway.
            const double hz = 375 * std::exp2(2 * pos);
            const double g = std::tan(std::numbers::pi * hz / rate);
            const double v = (band + g * (x - low)) / (1 + g * (g + k));
            band = 2*v - band;
            low += 2*g*v;
            x = float(level * (x + mix * (2*k*v - x)));
        }
    }
};

template<class T>
std::unique_ptr<Processor> make() { return std::make_unique<T>(); }
}

void addDriveFilter(Catalog& models) {
    models.push_back({"clean-boost", "Clean Boost", "drive", {
        {"boost", "Boost", "dB", 0, 24, 4},
        {"cut", "Bass Cut", "Hz", 10, 350, 35}
    }, make<CleanBoost>});
    models.push_back({"treble-booster", "Treble Booster", "drive", {
        {"boost", "Boost", "dB", 0, 38, 15},
        {"range", "Range", "Hz", 180, 3200, 1800},
        {"level", "Level", "dB", -36, 3, -3}
    }, make<Oversampled<Saturator<false>>>});
    models.push_back({"bias-fuzz", "Bias Fuzz", "drive", {
        {"fuzz", "Fuzz", "dB", 0, 40, 20},
        {"bias", "Bias", "%", 0, 100, 35},
        {"tone", "Tone", "Hz", 600, 10500, 3700},
        {"level", "Level", "dB", -48, 0, -17}
    }, make<Oversampled<Saturator<true>>>});
    const Parameter resonance{"resonance", "Resonance", "Q", .5f, 10, 3};
    const Parameter mix{"mix", "Mix", "%", 0, 100, 85};
    const Parameter level{"level", "Level", "dB", -36, 6, -3};
    models.push_back({"wah", "Wah", "filter", {
        {"position", "Position", "%", 0, 100, 50}, resonance, mix, level
    }, make<Wah<false>>});
    models.push_back({"auto-wah", "Auto Wah", "filter", {
        {"sensitivity", "Sensitivity", "dB", 0, 48, 22},
        {"attack", "Attack", "ms", 1, 100, 8},
        {"release", "Release", "ms", 20, 1000, 160},
        {"depth", "Depth", "%", -100, 100, 100}, resonance, mix, level
    }, make<Wah<true>>});
}
}
