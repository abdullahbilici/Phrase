#include "check.hpp"
#include "engine/session.hpp"
#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <iostream>
#include <thread>
using namespace phrase;

Rig level(bool muted) {
    Rig r(48000,64);
    auto s = r.split(0);
    r.setMute(s, muted);
    r.setOutput(s);
    return r;
}

Rig echo(float mix) {
    Rig r(48000,64);
    auto fx = r.add(0,"digital-delay");
    r.setParameter(fx,"time",30);
    r.setParameter(fx,"mix",mix);
    r.setOutput(fx);
    return r;
}

Rig effect(std::string_view model, int block, float ms, float feedback, bool bypass = false) {
    Rig r(48000, block);
    auto fx = r.add(0, model);
    r.setOutput(fx);
    r.setParameter(fx, "mix", 100);
    if (model.ends_with("delay")) {
        r.setParameter(fx, "time", ms);
        r.setParameter(fx, "feedback", feedback);
    }
    r.setBypass(fx, bypass);
    return r;
}

// Compare an edit against two independent fixed-time processors. Split
// blocks at the edit so the adoption sample is identical for all sizes.
void delayEdit(std::string_view id, int block, int edit, int target, float feedback) {
    Session actual(effect(id, block, 300, feedback));
    auto old = effect(id, block, 300, feedback);
    auto next = effect(id, block, target, feedback);
    std::vector<float> input(block), silence(block);
    float error = 0;
    for (int pos=0; pos<96000;) {
        if (pos == edit) actual.publish(effect(id, block, target, feedback));
        int n = std::min(block, (pos < edit ? edit : 96000) - pos);
        input[0] = pos == 0 ? 1.f : (pos == edit && feedback > 0 ? .5f : 0.f);
        auto x = std::span(input).first(n);
        auto zero = std::span(silence).first(n);
        auto y = actual.render(x);
        auto a = old.render(pos < edit ? x : zero);
        auto b = next.render(pos < edit ? zero : x);
        for (int j=0; j<n; ++j) {
            CHECK(std::isfinite(y[j]));
            error = std::max(error, std::abs(y[j] - (a[j] + b[j])));
        }
        pos += n;
    }
    CHECK(error < 1e-6f);
}

float editPeak(std::string_view id, bool sine, bool sweep) {
    Session s(effect(id, 64, 300, 0));
    std::array<float,64> input{};
    float peak = 0;
    // A 1 ms reduction every 48 samples deliberately aligns 101 arrivals.
    int n = sweep ? 48 : 64;
    for (int pos=0; pos<48000; pos+=n) {
        if (sweep && pos >= 19200 && pos <= 24000)
            s.publish(effect(id, 64, 300 - (pos-19200)/48, 0));
        if (!sweep && pos == 19200) s.publish(effect(id, 64, 285, 0));
        for (int j=0; j<n; ++j)
            input[j] = sine ? .1f * std::sin(2*3.141592653589793*440*(pos+j)/48000) : .1f;
        for (float v : s.render(std::span(input).first(n))) {
            CHECK(std::isfinite(v));
            peak = std::max(peak, std::abs(v));
        }
    }
    CHECK(peak > .09f && peak <= .20001f);
    return peak;
}

void bypassMemory(std::string_view id) {
    Session s(effect(id,64,300,35));
    std::array<float,64> block{};
    block[0] = 1;
    s.render(block);
    s.publish(effect(id,64,300,35,true));
    block.fill(0);
    for (int i=0; i<12; ++i) {
        // A late attack is still buffered by the chorus when the fade ends.
        block[0] = i == 10 ? 1.f : 0.f;
        s.render(block);
    }
    for (int i=0; i<750; ++i) {
        block.fill(i == 749 ? .25f : 0.f);
        auto y = s.render(block);
        CHECK(std::equal(y.begin(), y.end(), block.begin()));
    }
    s.publish(effect(id,64,300,35));
    block.fill(0);
    for (int i=0; i<1600; ++i)
        for (float v : s.render(block)) CHECK(v == 0);
}

int main() {
    for (auto id : {"digital-delay", "tape-delay"}) {
        for (int block : {32,64,127,128,256,512}) {
            delayEdit(id, block, 9600, 50, 0);
            delayEdit(id, block, 19200, 600, 0);
            delayEdit(id, block, 9600, 100, 35);
            delayEdit(id, block, 19200, 600, 35);
        }
        std::cout << id << " 300->285 ms DC/sine and sweep peaks "
                  << editPeak(id,false,false) << " " << editPeak(id,true,false)
                  << " " << editPeak(id,false,true) << "\n";
    }
    for (auto id : {"digital-delay","tape-delay","room-reverb","hall-reverb","chorus"})
        bypassMemory(id);

    std::array<float,64> block{};
    block.fill(1);
    Session s(level(false));
    s.publish(level(true));
    float last = 1;
    for (int i=0; i<12; ++i)
        for (float x : s.render(block)) {
            CHECK(x <= last && last-x < .002f);
            last = x;
        }
    CHECK(last == 0);
    s.publish(Rig(48000,64));
    for (int i=0; i<12; ++i)
        for (float x : s.render(block)) {
            CHECK(x >= last && x-last < .002f);
            last = x;
        }
    CHECK(last == 1);
    // The first echo must survive a mix change after the input impulse.
    Session d(echo(10));
    block.fill(0);
    block[0] = .5f;
    d.render(block);
    block[0] = 0;
    d.publish(echo(100));
    for (int i=1; i<22; ++i) d.render(block);
    CHECK(d.render(block)[32] == .5f);

    std::atomic<bool> done{};
    std::thread producer([&] {
        for (int i=0; i<5000; ++i)
            s.publish(i%3 ? level(i%2) : Rig(48000,64));
        s.publish(level(true));
        done = true;
    });
    block.fill(1);
    while (!done)
        for (float v : s.render(block)) CHECK(std::isfinite(v) && v >= 0 && v <= 1);
    producer.join();
    for (int i=0; i<32; ++i) s.render(block);
    CHECK(s.render(block).back() == 0);
}
