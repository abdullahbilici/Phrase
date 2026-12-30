#include "check.hpp"
#include "engine/factory.hpp"
#include <algorithm>
#include <array>
#include <cmath>
#include <iostream>
#include <numbers>
#include <stdexcept>

using namespace phrase;

template<class F> void rejects(F fn) {
    try { fn(); } catch (const std::logic_error&) { return; }
    throw std::runtime_error("Invalid operation accepted");
}

void modelTest(const Model& m, double rate, std::span<const float> input) {
    Rig rig(rate, input.size());
    auto a = rig.add(Rig::input, m.id);
    auto b = rig.add(Rig::input, m.id);
    rig.setOutput(a);
    rig.enableTiming(true);
    auto first = rig.render(input);
    CHECK(std::equal(first.begin(), first.end(), rig.signal(b).begin()));
    CHECK(rig.meter(a).peak > 0);
    CHECK(std::isfinite(rig.meter(a).budgetPercent));
    std::vector<float> expected(first.begin(), first.end());
    const bool unchanged = std::equal(expected.begin(), expected.end(), input.begin());
    CHECK(unchanged == (m.category == "eq"));
    rig.reset();
    for (std::size_t i = 0; i < input.size(); i += 64) {
        auto block = rig.render(input.subspan(i, std::min<std::size_t>(64, input.size()-i)));
        for (std::size_t j = 0; j < block.size(); ++j)
            CHECK(std::abs(expected[i+j] - block[j]) < 1e-5f);
    }
    for (bool high : {false,true}) {
        for (const auto& p : m.parameters)
            rig.setParameter(a, p.id, high ? p.maximum : p.minimum);
        for (auto v : rig.render(input)) CHECK(std::isfinite(v));
    }
    rig.setBypass(a, true);
    auto processor=m.create();
    processor->prepare(rate,input.size());
    const auto lag=processor->latencySamples();
    rig.reset();
    const auto bypass=rig.render(input);
    CHECK(lag<input.size());
    for(std::size_t i=0;i<input.size();++i)
        CHECK(bypass[i] == (i<lag ? 0.f : input[i-lag]));
    rig.setMute(a, true);
    for (auto v : rig.render(input)) CHECK(v == 0);
    CHECK(rig.meter(b).peak > 0);
    CHECK(std::equal(input.begin(), input.end(), rig.signal(Rig::input).begin()));
}

void fixedDelayTests() {
    for (auto id : {"digital-delay", "tape-delay"}) {
        const bool tape = std::string_view(id) == "tape-delay";
        // Original fixed-time impulse peaks, including feedback and filtering.
        const float peaks[] = {tape ? .0787552f : .25f, tape ? .0126918f : .0875f,
                               tape ? .00332433f : .030625f};
        Rig r(48000,64);
        r.setOutput(r.add(0,id));
        std::array<float,64> x{};
        x[0] = 1;
        CHECK(r.render(x)[0] == .75f);
        x.fill(0);
        for (int k=1; k<676; ++k) {
            auto y = r.render(x);
            if (k % 225 == 0)
                CHECK(std::abs(*std::max_element(y.begin(),y.end()) - peaks[k/225-1]) < 1e-6f);
        }
        r.reset();
        x[0] = 1;
        r.render(x);
        r.setBypass(1,true);
        CHECK(r.render(x)[0] == 1);
        r.setBypass(1,false);
        x.fill(0);
        for (int k=0; k<250; ++k)
            for (float v : r.render(x)) CHECK(v == 0);
    }
    // A 44.1-sample delay splits the first arrival across adjacent frames.
    Rig fractional(44100,64);
    fractional.setOutput(fractional.add(0,"digital-delay"));
    fractional.setParameter(1,"time",1);
    fractional.setParameter(1,"mix",100);
    std::array<float,64> pulse{};
    pulse[0] = 1;
    auto y = fractional.render(pulse);
    CHECK(std::abs(y[44]-.9f)<1e-6f && std::abs(y[45]-.1f)<1e-6f);
}

void aliasTest() {
    auto rig = buildChain(factoryChain("lead"),48000,64);
    std::array<float,64> x{};
    double re=0, im=0, main=0, mainIm=0;
    for (int pos=0; pos<48000; pos+=64) {
        for (int j=0; j<64; ++j) x[j]=.1f*std::sin(2*std::numbers::pi*5100*(pos+j)/48000);
        auto y = rig.render(x);
        for (int j=0; j<64; ++j) {
            if (pos+j<24000) continue;
            const double phase = 2*std::numbers::pi*(pos+j)/48000;
            re += y[j]*std::cos(2100*phase);
            im += y[j]*std::sin(2100*phase);
            main += y[j]*std::cos(5100*phase);
            mainIm += y[j]*std::sin(5100*phase);
        }
    }
    CHECK(std::hypot(main,mainIm)/12000 > .03);
    CHECK(std::hypot(re,im)/12000 < .0001);
}

void duckTest() {
    for (auto id : {"duck-delay","duck-reverb"}) {
        Rig rig(48000,64);
        auto fx = rig.add(0,id);
        rig.setOutput(fx);
        rig.setParameter(fx,"mix",100);
        auto measure = [&](float depth) {
            rig.reset();
            rig.setParameter(fx,"duck",depth);
            std::array<float,64> x{};
            double energy=0;
            for (int i=0;i<48000;i+=64) {
                for(int j=0;j<64;++j) x[j]=.15f*std::sin(.058f*(i+j));
                for(float v:rig.render(x)) if(i>=24000) energy+=v*v;
            }
            return energy;
        };
        const auto plain=measure(0);
        const auto ducked=measure(100);
        CHECK(plain>0 && ducked>0 && ducked < .2*plain);
    }
}

void effectTests() {
    duckTest();
    aliasTest();
    fixedDelayTests();
    std::array<float,64> block{};
    Rig gate(48000,64);
    gate.setOutput(gate.add(0,"noise-gate"));
    block.fill(.0001f);
    CHECK(gate.render(block).back() == 0);
    block.fill(.4f);
    CHECK(gate.render(block).back() > .2f);
    block.fill(.003f);
    for (int i=0; i<250; ++i) gate.render(block);
    CHECK(gate.render(block).back() > .0029f);
    block.fill(.0001f);
    CHECK(gate.render(block).back() > 0);
    for (int i=0; i<1300; ++i) gate.render(block);
    CHECK(gate.render(block).back() == 0);

    for (auto id : {"digital-delay","tape-delay","room-reverb","hall-reverb","chorus"}) {
        Rig r(48000,64);
        const auto fx = r.add(0,id);
        r.setOutput(fx);
        r.setParameter(fx,"mix",100);
        block.fill(0);
        block[0] = 1;
        for (auto x : r.render(block)) CHECK(x == 0);
        block[0] = 0;
        int first = -1;
        double energy = 0;
        for (int n=64; n<48000; n+=64) {
            for (auto x : r.render(block)) {
                if (first < 0 && x != 0) first = n;
                energy += x*x;
            }
        }
        CHECK(std::isfinite(energy) && energy > 0);
        if (std::string_view(id).ends_with("delay")) CHECK(first == 14400);
        r.reset();
        for (int i=0; i<750; ++i)
            for (auto x : r.render(block)) CHECK(x == 0);
    }
}

void chainTests() {
    for (auto name : {"clean","rhythm","lead"}) {
        auto chain = factoryChain(name);
        auto a = buildChain(chain,48000,64);
        replace(chain,"cab","open-1x12");
        replace(chain,"verb","hall-reverb");
        replace(chain,"amp","clean-amp");
        if (std::string_view(name) == "clean") replace(chain,"mod","tremolo");
        auto b = buildChain(chain,48000,64);
        std::array<float,64> x{};
        double delta = 0;
        for (int i=0; i<750; ++i) {
            for (int j=0; j<64; ++j) x[j] = i < 125 ? .2f * std::sin(.06f*(i*64+j)) : 0;
            auto y = a.render(x);
            auto z = b.render(x);
            for (int j=0; j<64; ++j) delta += std::abs(y[j]-z[j]);
        }
        CHECK(std::isfinite(delta) && delta > 0);
        rejects([&]{replace(chain,"missing","chorus");});
        rejects([&]{replace(chain,"amp","missing");});
    }
}

int main() {
    effectTests();
    chainTests();
    std::array<float, 517> input{};
    for (std::size_t i=0; i<input.size(); ++i) input[i] = 0.6f * std::sin(i * 0.13f);
    CHECK(!catalog().empty());
    for (const auto& model : catalog()) {
        for (auto rate : {44100,48000,96000}) modelTest(model, rate, input);
        std::cout << model.id << " passed\n";
    }
    Rig r(48000,64);
    auto fork = r.split(Rig::input);
    auto a = r.add(fork, "clean-amp");
    auto b = r.add(fork, "hard-distortion");
    auto mix = r.mix(a,b,0.25f);
    r.setOutput(mix);
    auto block = std::span(input).first(64);
    auto result = r.render(block);
    CHECK(result.size() == 64);
    for (std::size_t i=0; i<64; ++i)
        CHECK(std::abs(result[i] - (0.75f*r.signal(a)[i] + 0.25f*r.signal(b)[i])) < 1e-6f);
    r.setBalance(mix, 1);
    r.setBypass(b,true);
    CHECK(std::equal(block.begin(), block.end(), r.render(block).begin()));
    CHECK(r.render(input).empty());
    CHECK(r.render({}).empty());
    rejects([&]{r.add(0,"missing");});
    rejects([&]{r.mix(a,999);});
    rejects([&]{r.setBalance(mix,2);});
    rejects([&]{r.setParameter(a,"gain",1000);});
    rejects([&]{r.setParameter(a,"missing",1);});
    rejects([&]{r.setBypass(mix,true);});
}
