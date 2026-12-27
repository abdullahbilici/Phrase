#pragma once
#include "module.hpp"
#include <cmath>
#include <numbers>

namespace phrase {
// Run an existing time effect fully wet. The input detector acts on the
// return only, leaving the decay/feedback state intact between notes.
template<class Effect, int mixIndex>
class Ducking final : public Processor {
    Effect effect;
    std::vector<float> wet;
    float envelope{}, low{}, attack{};
    double hz{};
public:
    template<class... Args>
    explicit Ducking(Args... args) : effect(args...) {}
    void prepare(double rate, std::size_t block) override {
        wet.resize(block);
        hz = rate;
        attack = float(-std::expm1(-1/(.004*rate)));
        effect.prepare(rate,block);
        reset();
    }
    void reset() noexcept override {
        envelope = low = 0;
        effect.reset();
    }
    void process(std::span<float> x, std::span<const float> p) noexcept override {
        float settings[]{p[0],p[1],p[2]};
        settings[mixIndex] = 100;
        const float mix = p[mixIndex]*.01f;
        const float release = float(-std::expm1(-1000/(hz*p[4])));
        const float cutoff = float(-std::expm1(-2*std::numbers::pi*p[5]/hz));
        for (std::size_t i=0; i<x.size(); ++i) {
            low += cutoff * (x[i]-low);
            wet[i] = x[i]-low;
        }
        effect.process(std::span(wet).first(x.size()),settings);
        for (std::size_t i=0; i<x.size(); ++i) {
            const float v = std::abs(x[i]);
            envelope += (v > envelope ? attack : release)*(v-envelope);
            const float duck = 1 - p[3]*.01f*envelope/(envelope+.025f);
            x[i] = (1-mix)*x[i] + mix*duck*wet[i];
        }
    }
};

inline void addDuckingControls(Model& model) {
    model.parameters.insert(model.parameters.end(), {
        {"duck","Ducking","%",0,100,65},
        {"recovery","Recovery","ms",40,1000,220},
        {"low-cut","Wet Low Cut","Hz",40,500,150}
    });
}
}
