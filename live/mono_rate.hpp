#pragma once
#include <algorithm>
#include <array>
#include <cmath>
#include <numbers>
#include <span>
#include <vector>

namespace phrase {
// Streaming rational conversion for captures trained at another sample rate.
// Output clock advances in integer ticks, so a sequence of short control
// ramps consumes exactly as many samples as one continuous block.
class MonoRate {
    static constexpr int taps = 64, phases = 512;
    using Kernel = std::array<float,taps>;
    std::vector<Kernel> filters;
    std::array<float,taps*2> history{};
    int source{}, target{}, phase{}, index{};
public:
    static constexpr int delay = taps/2;
    void prepare(int from, int to) {
        source = from;
        target = to;
        filters.resize(phases);
        const double band = .94 * std::min(1., double(to)/from);
        constexpr double pi = std::numbers::pi;
        for (int i=0; i<phases; ++i) {
            double sum = 0;
            for (int j=0; j<taps; ++j) {
                const double x = j - delay + double(i)/phases;
                const double w = .42 + .5*std::cos(pi*x/delay) + .08*std::cos(2*pi*x/delay);
                filters[i][j] = float(w*(x == 0 ? band : std::sin(pi*band*x)/(pi*x)));
                sum += filters[i][j];
            }
            for (float& v : filters[i]) v /= float(sum);
        }
        reset();
    }
    void reset() noexcept {
        phase = index = 0;
        history.fill(0);
    }
    int convert(std::span<const float> in, float* out) noexcept {
        int count = 0;
        for (const float x : in) {
            index = (index+taps-1)%taps;
            history[index] = history[index+taps] = x;
            while (phase < target) {
                const auto& filter = filters[phase*phases/target];
                float sum = 0;
                for (int j=0; j<taps; ++j) sum += filter[j]*history[index+j];
                out[count++] = sum;
                phase += source;
            }
            phase -= target;
        }
        return count;
    }
};
}
