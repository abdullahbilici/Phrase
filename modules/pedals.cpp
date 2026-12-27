#include "engine/oversample.hpp"
#include "level.hpp"

#include <algorithm>
#include <cmath>
#include <numbers>

namespace phrase {
namespace {
// Average each clipping curve over the segment between two input samples.
// This reduces aliasing without a separate oversampling buffer.
float hardClip(float a, float b) {
    if (a > b) std::swap(a, b);
    if (a >= 1.0f) return 1.0f;
    if (b <= -1.0f) return -1.0f;
    if (a >= -1.0f && b <= 1.0f) return (a + b) * 0.5f;
    const float lo = std::max(a, -1.0f);
    const float hi = std::min(b, 1.0f);
    const float area = (a - lo) + (hi - lo) * (hi + lo) * 0.5f + (b - hi);
    return area / (b - a);
}

float softClip(float a, float b) {
    // Rationalized divided difference of sqrt(1 + x^2).
    return (a + b) / (std::sqrt(1.0f + a*a) + std::sqrt(1.0f + b*b));
}

template<bool hard>
class Drive final : public Processor {
    float radiansPerHz = 0;
    float bass = 0, previous = 0, tone = 0;

public:
    void prepare(double sampleRate, std::size_t) override {
        radiansPerHz = static_cast<float>(2 * std::numbers::pi / sampleRate);
        reset();
    }

    void reset() noexcept override { bass = previous = tone = 0; }

    void process(std::span<float> samples, std::span<const float> values) noexcept override {
        const float drive = gainFromDb(values[0]);
        const float lowCut = 1 - std::exp(-radiansPerHz * (hard ? 85 : 180));
        const float highCut = 1 - std::exp(-radiansPerHz * values[1]);
        const float level = gainFromDb(values[2]);
        for (float& x : samples) {
            bass += lowCut * (x - bass);
            // Leave some low end clean on the softer drive.
            const float driven = drive * (x - bass);
            const float clipped = hard ? hardClip(previous, driven) : softClip(previous, driven);
            previous = driven;
            tone += highCut * (clipped - tone);
            x = level * (hard ? tone : tone + bass);
        }
    }
};

// RC low-pass with an antiparallel diode pair to ground. Solve the
// backward-Euler current balance with bounded Newton iterations at 4x.
class DiodeDrive final : public Processor {
    double voltage{}, bass{}, cap{}, radians{};
public:
    void prepare(double rate, std::size_t) override {
        radians = 2 * std::numbers::pi / rate;
        cap = 4700 * 3.3e-9 * rate;
        reset();
    }
    void reset() noexcept override { voltage = bass = 0; }
    void process(std::span<float> samples, std::span<const float> p) noexcept override {
        const double drive = gainFromDb(p[0]), level = gainFromDb(p[2]);
        const double filter = -std::expm1(-radians*p[1]);
        constexpr double scale = 2*4700*2.5e-9, thermal = .046;
        for (float& x : samples) {
            bass += filter*(x-bass);
            const double input = drive*(x-bass)+cap*voltage;
            const double limit = thermal*std::asinh(std::abs(input)/scale);
            double v = std::copysign(std::min(limit,std::abs(input)/(1+cap)),input);
            for (int i=0; i<5; ++i) {
                const double e = std::exp(v/thermal);
                const double current = .5*scale*(e-1/e);
                const double slope = .5*scale*(e+1/e)/thermal;
                v -= ((1+cap)*v + current - input)/(1+cap+slope);
            }
            voltage = v;
            x = float(level*(v + bass));
        }
    }
};

class Compressor final : public Processor {
    float millisecondsPerFrame = 0;
    float reductionDb = 0, detector = 0, fall = 0;

public:
    void prepare(double sampleRate, std::size_t) override {
        millisecondsPerFrame = static_cast<float>(1000 / sampleRate);
        fall = float(std::exp(-1/(.006*sampleRate)));
        reset();
    }

    void reset() noexcept override { reductionDb = detector = 0; }

    void process(std::span<float> samples, std::span<const float> values) noexcept override {
        const float threshold = gainFromDb(values[0]);
        const float slope = 1 - 1 / values[1];
        const float attack = -std::expm1(-millisecondsPerFrame / values[2]);
        const float release = -std::expm1(-millisecondsPerFrame / values[3]);
        for (float& x : samples) {
            // Hold the envelope across zero crossings and ease into the ratio
            // over a 6 dB knee instead of switching at a single sample.
            detector = std::max(std::abs(x), detector*fall);
            const float over = detector > .7f*threshold ? 20*std::log10(detector/threshold) : -3.f;
            const float target = slope * (over >= 3 ? over : over <= -3 ? 0 : (over+3)*(over+3)/12);
            reductionDb += (target > reductionDb ? attack : release) * (target - reductionDb);
            x *= gainFromDb(values[4] - reductionDb);
        }
    }
};

template<class T>
std::unique_ptr<Processor> makePedal() { return std::make_unique<T>(); }
}

void addPedals(Catalog& catalog) {
    catalog.push_back({"soft-overdrive", "Soft Overdrive", "drive", {
        {"drive", "Drive", "dB", 0, 36, 12},
        {"tone", "Tone", "Hz", 500, 12000, 4800},
        {"level", "Level", "dB", -48, 6, -10}
    }, makePedal<Oversampled<Drive<false>>>});
    catalog.push_back({"hard-distortion", "Hard Distortion", "drive", {
        {"drive", "Drive", "dB", 0, 48, 24},
        {"tone", "Tone", "Hz", 500, 12000, 3200},
        {"level", "Level", "dB", -48, 6, -16}
    }, makePedal<Oversampled<Drive<true>>>});
    catalog.push_back({"diode-drive", "Diode Drive", "drive", {
        {"drive", "Drive", "dB", 0, 36, 14},
        {"cut", "Bass Cut", "Hz", 40, 900, 180},
        {"level", "Level", "dB", -48, 6, -12}
    }, makePedal<Oversampled<DiodeDrive>>});
    catalog.push_back({"compressor", "Compressor", "dynamics", {
        {"threshold", "Threshold", "dBFS", -60, 0, -20},
        {"ratio", "Ratio", ":1", 1, 20, 4},
        {"attack", "Attack", "ms", 0.1f, 100, 8},
        {"release", "Release", "ms", 10, 1000, 120},
        {"makeup", "Makeup", "dB", 0, 24, 3}
    }, makePedal<Compressor>});
}
}
