#pragma once
#include "module.hpp"
#include <array>
#include <cmath>
#include <numbers>

namespace phrase {
// Two sixth-order Butterworth filters at 0.41 times the base rate.
// Minimum-phase sections keep pick attacks near the input without FIR lookahead.
template<class Effect>
class Oversampled final : public Processor {
    struct Section {
        double b{}, a1{}, a2{}, s1{}, s2{};
        double tick(double x) noexcept {
            const double y = b*x + s1;
            s1 = 2*b*x - a1*y + s2;
            s2 = b*x - a2*y;
            return y;
        }
    };
    struct Filter {
        std::array<Section,3> stages{};
        void reset() noexcept {
            const double k = std::tan(std::numbers::pi * .41 / 4);
            for (int i=0; i<3; ++i) {
                const double d = 2*k*std::cos((2*i+1)*std::numbers::pi/12);
                const double norm = 1/(1+d+k*k);
                stages[i] = {k*k*norm,2*(k*k-1)*norm,(1-d+k*k)*norm};
            }
        }
        float tick(double x) noexcept {
            for (auto& stage : stages) x = stage.tick(x);
            return static_cast<float>(x);
        }
    } up, down;
    Effect effect;
    std::vector<float> scratch;
public:
    void prepare(double rate, std::size_t block) override {
        scratch.resize(block*4);
        effect.prepare(rate*4, block*4);
        reset();
    }
    void reset() noexcept override {
        up.reset();
        down.reset();
        effect.reset();
    }
    void process(std::span<float> x, std::span<const float> p) noexcept override {
        auto high = std::span(scratch).first(4*x.size());
        for (std::size_t i=0; i<x.size(); ++i) {
            high[4*i] = up.tick(4*x[i]);
            for (int j=1; j<4; ++j) high[4*i+j] = up.tick(0);
        }
        effect.process(high, p);
        for (std::size_t i=0; i<x.size(); ++i) {
            for (int j=0; j<3; ++j) down.tick(high[4*i+j]);
            x[i] = down.tick(high[4*i+3]);
        }
    }
};
}
