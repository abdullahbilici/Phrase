#include "engine/module.hpp"
#include <cmath>
#include <numbers>

namespace phrase {
namespace {
template<bool chorus>
class Modulation final : public Processor {
    double rate{}, phase{};
    std::vector<float> line;
    std::size_t head{}, valid{};
public:
    void prepare(double sampleRate, std::size_t) override {
        rate = sampleRate;
        if constexpr (chorus) line.resize(static_cast<std::size_t>(0.025 * rate) + 2);
        reset();
    }
    void reset() noexcept override {
        valid = 0;
        phase = 0;
        head = 0;
    }
    void process(std::span<float> samples, std::span<const float> p) noexcept override {
        constexpr double turn = 2 * std::numbers::pi;
        const double step = turn * p[0] / rate;
        const float depth = p[1] * .01f;
        for (float& x : samples) {
            const double wave = std::sin(phase);
            phase += step;
            if (phase >= turn) phase -= turn;
            if constexpr (chorus) {
                // Interpolate between adjacent taps as delay moves from 6 to 22 ms.
                const double delay = rate * (.014 + .008 * depth * wave);
                const auto whole = static_cast<std::size_t>(delay);
                const auto i = (head + line.size() - whole) % line.size();
                const auto prev = i == 0 ? line.size() - 1 : i - 1;
                const float wet = std::lerp(valid >= whole ? line[i] : 0.f,
                                            valid > whole ? line[prev] : 0.f, float(delay - whole));
                if (valid < line.size()) ++valid;
                line[head] = x;
                head = (head + 1) % line.size();
                x = std::lerp(x, wet, p[2] * .01f);
            } else {
                x *= 1.f - depth * float(.5 + .5 * wave);
            }
        }
    }
};
}

void addModulation(Catalog& models) {
    models.push_back({"chorus", "Chorus", "modulation", {
        {"rate", "Rate", "Hz", .05f, 5, .85f},
        {"depth", "Depth", "%", 0, 100, 40},
        {"mix", "Mix", "%", 0, 100, 30}
    }, []() -> std::unique_ptr<Processor> { return std::make_unique<Modulation<true>>(); }});
    models.push_back({"tremolo", "Tremolo", "modulation", {
        {"rate", "Rate", "Hz", .1f, 15, 4},
        {"depth", "Depth", "%", 0, 100, 50}
    }, []() -> std::unique_ptr<Processor> { return std::make_unique<Modulation<false>>(); }});
}
}
