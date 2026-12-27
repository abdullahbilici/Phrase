#include "check.hpp"
#include "engine/module.hpp"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <iostream>
#include <numbers>

namespace phrase { void addDriveFilter(Catalog&); }
namespace {
using namespace phrase;
using Signal = std::vector<float>;
constexpr double tau = 2 * std::numbers::pi;

Signal sine(int rate, double frequency, double amplitude = .1) {
    Signal signal(rate);
    for (int i = 0; i < rate; ++i)
        signal[i] = float(amplitude * std::sin(tau * frequency * i / rate));
    return signal;
}

// Integer even frequencies give coherent bins over the settled half second.
double bin(const Signal& signal, int frequency) {
    double re = 0, im = 0;
    for (std::size_t i = signal.size()/2; i < signal.size(); ++i) {
        const double phase = tau * frequency * i / signal.size();
        re += signal[i] * std::cos(phase);
        im += signal[i] * std::sin(phase);
    }
    return 4 * std::hypot(re, im) / signal.size();
}

Signal render(const Model& m, int rate, Signal controls, double hz, double amplitude) {
    auto processor = m.create();
    processor->prepare(rate, rate);
    auto signal = sine(rate, hz, amplitude);
    processor->process(signal, controls);
    return signal;
}

void continuity(const Model& model, int rate) {
    Signal controls, high, low;
    for (auto p : model.parameters) {
        controls.push_back(p.initial);
        high.push_back(p.maximum);
        low.push_back(p.minimum);
    }
    auto processor = model.create();
    auto input = sine(rate, 330);
    processor->prepare(rate, input.size());
    auto expected = input;
    processor->process(expected, controls);
    for (int block : {1, 32, 63, 128, 512}) {
        auto signal = input;
        processor->reset();
        for (int i = 0; i < rate; i += block)
            processor->process(std::span(signal).subspan(i, std::min(rate-i, block)), controls);
        CHECK(expected == signal);
    }
    // A large automation step may change the slope but must not replace the
    // live state or step straight to the new gain at this sample.
    processor->reset();
    auto transition = input;
    const int split = rate / 3 + 13;
    processor->process(std::span(transition).first(split), controls);
    processor->process(std::span(transition).subspan(split), high);
    CHECK(std::abs(transition[split] - expected[split]) < .015);
    // Alternate both extremes with active filter state, including mid-cycle.
    auto signal = input;
    for (int i = 0; i < rate; i += 31)
        processor->process(std::span(signal).subspan(i, std::min(rate-i, 31)), i%2 ? low : high);
    for (float v : signal) CHECK(std::isfinite(v) && std::abs(v) < 2);
    processor->reset();
    std::fill(signal.begin(), signal.end(), 0.f);
    for (int i = 0; i < rate; i += 31)
        processor->process(std::span(signal).subspan(i, std::min(rate-i, 31)), i%2 ? low : high);
    for (float v : signal) CHECK(v == 0.f);
    if (rate == 48000) {
        auto begin = std::chrono::steady_clock::now();
        for (int i = 0; i < rate; i += 64)
            processor->process(std::span(input).subspan(i, 64), controls);
        std::cout << model.id << " ms per second "
                  << std::chrono::duration<double,std::milli>(std::chrono::steady_clock::now()-begin).count()
                  << '\n';
    }
}

void character(const Model& m, int rate) {
    if (m.id == "wah") {
        for (float pos : {0.f, 50.f, 100.f}) {
            const int peak = int(375 * std::exp2(pos / 50));
            auto level = [&](int hz) { return bin(render(m, rate, {pos, 4, 100, 0}, hz, .1), hz); };
            CHECK(std::abs(level(peak) - .2) < .0001);
            CHECK(level(peak * 2) < .035);
            CHECK(std::abs(bin(render(m, rate, {pos, 4, 0, 0}, 330, .1), 330) - .1) < 1e-6);
        }
    } else if (m.id == "auto-wah") {
        auto normalized = [&](double amp, float direction) {
            return bin(render(m, rate, {30, 4, 120, direction, 3, 100, 0}, 1200, amp), 1200) / amp;
        };
        CHECK(normalized(.15, 100) > 4 * normalized(.002, 100));
        CHECK(normalized(.002, -100) > 3 * normalized(.15, -100));
        CHECK(std::abs(normalized(.15, 0)-normalized(.002, 0)) < 1e-5);
        // Attack should affect opening speed; after excitation a long release
        // should retain a wider sweep into the quiet tail.
        auto transient = [&](float attack, float release, bool tail) {
            auto voice = m.create();
            voice->prepare(rate, rate);
            auto tone = sine(rate, 1200, .15);
            for (int i=rate/2; i<rate; ++i) tone[i] *= .01f;
            voice->process(tone, Signal{30,attack,release,100,3,100,0});
            const int first = tail ? rate * 7 / 10 : rate / 200;
            double energy = 0.;
            for (int i=first; i<first+rate/100; ++i) energy += tone[i]*tone[i];
            return energy;
        };
        CHECK(transient(1,120,false) > transient(100,120,false));
        CHECK(transient(4,1000,true) > transient(4,20,true));
    } else if (m.id == "clean-boost") {
        auto signal = render(m, rate, {12, 10}, 1000, .01);
        CHECK(std::abs(bin(signal, 1000) - .03981) < 1e-5);
        CHECK(bin(signal, 3000) < 1e-8);
        CHECK(bin(render(m, rate, {0, 200}, 200, .1), 200) < .071);
    } else {
        const bool fuzz = m.id == "bias-fuzz";
        const Signal params = fuzz ? Signal{20, 40, 3700, -17} : Signal{18, 2600, -6};
        auto signal = render(m, rate, params, 400, .2);
        CHECK(bin(signal, 0) < 1e-6);
        CHECK(bin(signal, 800) > .0001);
        if (fuzz) {
            CHECK(bin(render(m, rate, {20, 0, 3700, -17}, 400, .2), 800) < 1e-7);
        } else {
            CHECK(bin(render(m, rate, params, 3000, .001), 3000) >
                    10 * bin(render(m, rate, params, 100, .001), 100));
        }
        // A high note pushes the fifth harmonic above Nyquist. Its folded
        // image at fs - 5f must remain well below the fundamental.
        const int f = 2 * (rate * 69 / 1000);
        auto high = render(m, rate, params, f, .1);
        const double db = 20 * std::log10(bin(high, rate-5*f) / bin(high, f));
        std::cout << m.id << " " << rate << " folded fifth " << db << " dBc\n";
        CHECK(db < -55);
        for (int harmonic : {4, 6, 7}) {
            const double image = bin(high, rate - harmonic*f);
            CHECK(image < .006 * bin(high, f));
        }
    }
}
}

int main() {
    phrase::Catalog models;
    phrase::addDriveFilter(models);
    CHECK(models.size() == 5);
    for (auto& model : models)
        for (int rate : {44100, 48000, 96000}) {
            continuity(model, rate);
            character(model, rate);
        }
}
