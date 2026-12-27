#include "rig.hpp"
#include "module.hpp"
#include <algorithm>
#include <chrono>
#include <cmath>
#include <stdexcept>
#include <utility>

namespace phrase {
Rig::Rig(double sampleRate, std::size_t maxFrames) : rate(sampleRate), limit(maxFrames) {
    if (!std::isfinite(rate) || rate < 44100 || rate > 96000 || !limit)
        throw std::invalid_argument("Expected 44.1 to 96 kHz and a positive block size");
    append({});
}

Node Rig::append(Step step) {
    if (step.kind != Kind::source && (step.a >= steps.size() || step.b >= steps.size()))
        throw std::out_of_range("Unknown source");
    step.data.resize(limit);
    if (step.kind != Kind::source) {
        const auto first = steps[step.a].latency;
        step.latency = first;
        if (step.kind == Kind::mixer) {
            const auto second = steps[step.b].latency;
            step.latency = std::max(first,second);
            step.delaySecond = second < first;
            step.alignment.resize(step.latency - std::min(first,second));
        } else if (step.processor) {
            const auto latency = step.processor->latencySamples();
            step.latency += latency;
            step.alignment.resize(latency);
        }
    }
    steps.push_back(std::move(step));
    frames = 0;
    return steps.size() - 1;
}

Node Rig::add(Node source, std::string_view id) {
    for (const auto& m : catalog()) {
        if (m.id != id) continue;
        Step s{};
        s.kind = Kind::effect;
        s.a = source;
        s.model = &m;
        s.processor = m.create();
        if (!s.processor) throw std::logic_error("No processor");
        for (const auto& p : m.parameters) s.values.push_back(p.initial);
        s.processor->prepare(rate, limit);
        s.processor->reset();
        return append(std::move(s));
    }
    throw std::invalid_argument("Unknown model");
}

Node Rig::split(Node source) {
    Step s{};
    s.kind = Kind::splitter;
    s.a = source;
    return append(std::move(s));
}

static void checkBalance(float value) {
    if (!(value >= 0 && value <= 1)) throw std::invalid_argument("Invalid balance");
}

Node Rig::mix(Node a, Node b, float balance) {
    checkBalance(balance);
    Step s{};
    s.kind = Kind::mixer;
    s.a = a;
    s.b = b;
    s.balance = balance;
    return append(std::move(s));
}

void Rig::identify(Node node, std::string id) {
    steps.at(node).id = std::move(id);
}

bool Rig::sameLayout(const Rig& other) const noexcept {
    if (output != other.output || steps.size() != other.steps.size()) return false;
    for (std::size_t i = 0; i < steps.size(); ++i) {
        const auto& a = steps[i];
        const auto& b = other.steps[i];
        if (a.kind != b.kind || a.model != b.model || a.id != b.id || a.a != b.a || a.b != b.b)
            return false;
    }
    return true;
}

void Rig::retarget(Rig& other, std::size_t samples) noexcept {
    for (std::size_t i = 0; i < steps.size(); ++i) {
        auto& a = steps[i];
        auto& b = other.steps[i];
        if (a.bypass == b.bypass && a.mute == b.mute &&
            (a.ramp ? a.targetBalance : a.balance) == b.balance &&
            (a.ramp ? a.targets : a.values) == b.values) continue;
        a.targets.swap(b.values);
        // Scheduling controls apply to new input immediately. Intermediate
        // values would bunch unrelated samples onto the same output frame.
        for (std::size_t k = 0; k < a.values.size(); ++k)
            if (!a.model->parameters[k].ramp) a.values[k] = a.targets[k];
        a.targetBalance = b.balance;
        a.bypass = b.bypass;
        a.mute = b.mute;
        a.ramp = samples;
    }
}

void Rig::setOutput(Node source) {
    if (source >= steps.size()) throw std::out_of_range("Unknown output");
    output = source;
}

void Rig::setParameter(Node node, std::string_view id, float value) {
    auto& s = steps.at(node);
    if (s.model) {
        for (std::size_t i = 0; i < s.values.size(); ++i) {
            const auto& p = s.model->parameters[i];
            if (p.id != id) continue;
            if (!(p.minimum <= value && value <= p.maximum)) throw std::out_of_range("Invalid value");
            s.values[i] = value;
            return;
        }
    }
    throw std::invalid_argument("Unknown parameter");
}

void Rig::setBypass(Node node, bool value) {
    auto& s = steps.at(node);
    if (!s.processor) throw std::invalid_argument("Only processors support bypass");
    if (value && s.wet > 0 && !s.processor->drainOnBypass() && !s.processor->trackDuringBypass()) s.processor->reset();
    s.bypass = value;
    s.wet = value ? 0.f : 1.f;
}

void Rig::setMute(Node node, bool value) {
    if (node == input) throw std::invalid_argument("Raw input is read-only");
    auto& s = steps.at(node);
    s.mute = value;
    s.volume = value ? 0.f : 1.f;
}

void Rig::setBalance(Node node, float value) {
    checkBalance(value);
    auto& s = steps.at(node);
    if (s.kind != Kind::mixer) throw std::invalid_argument("Expected mixer");
    s.balance = value;
}

void Rig::reset() noexcept {
    frames = 0;
    for (auto& s : steps) {
        if (s.processor) s.processor->reset();
        s.cursor = 0;
        std::fill(s.alignment.begin(),s.alignment.end(),0.f);
        s.meter = {};
    }
}

std::span<const float> Rig::signal(Node node) const noexcept {
    if (node >= steps.size()) return {};
    return {steps[node].data.data(), frames};
}

std::span<const float> Rig::render(std::span<const float> mono) noexcept {
    frames = mono.size() <= limit ? mono.size() : 0;
    if (!frames) return {};
    using Clock = std::chrono::steady_clock;
    for (auto& s : steps) {
        const auto start = timing ? Clock::now() : Clock::time_point{};
        auto dst = std::span<float>(s.data).first(frames);
        const auto src = s.kind == Kind::source ? mono : signal(s.a);
        // Only changing nodes use short parameter ramps. All others process full blocks.
        const auto second = signal(s.b);
        for (std::size_t pos = 0; pos < frames;) {
            const auto n = s.ramp ? std::min({frames-pos, s.ramp, std::size_t(8)}) : frames-pos;
            auto chunk = dst.subspan(pos, n);
            if (s.ramp) {
                const float t = float(n) / float(s.ramp);
                for (std::size_t k = 0; k < s.values.size(); ++k)
                    s.values[k] = std::lerp(s.values[k], s.targets[k], t);
            }
            const bool finishingBypass = s.bypass && s.wet > 0 && s.ramp == n;
            if (s.kind != Kind::mixer) {
                if (s.bypass && s.wet == 0 && s.processor->drainOnBypass()) {
                    std::fill(chunk.begin(), chunk.end(), 0.f);
                    s.processor->process(chunk, s.values);
                } else {
                    std::copy_n(src.data()+pos, n, chunk.data());
                    if (s.processor && (!s.bypass || s.wet > 0 || s.processor->trackDuringBypass())) s.processor->process(chunk, s.values);
                }
            }
            for (std::size_t j = 0; j < n; ++j) {
                if (s.ramp) {
                    const float t = 1.f / float(s.ramp--);
                    s.balance = std::lerp(s.balance, s.targetBalance, t);
                    s.wet = std::lerp(s.wet, s.bypass ? 0.f : 1.f, t);
                    s.volume = std::lerp(s.volume, s.mute ? 0.f : 1.f, t);
                }
                float dry = src[pos+j];
                float other = s.kind == Kind::mixer ? second[pos+j] : 0.f;
                if (!s.alignment.empty()) {
                    // Keep the dry bypass and the faster parallel branch in time.
                    std::swap(s.delaySecond ? other : dry, s.alignment[s.cursor]);
                    if (++s.cursor == s.alignment.size()) s.cursor = 0;
                }
                if (s.kind == Kind::mixer)
                    chunk[j] = std::lerp(dry, other, s.balance);
                else if (s.wet < 1) chunk[j] = std::lerp(dry, chunk[j], s.wet);
                chunk[j] *= s.volume;
            }
            if (finishingBypass && !s.processor->drainOnBypass() && !s.processor->trackDuringBypass())
                s.processor->reset();
            pos += n;
        }
        s.meter = {};
        for (auto v : dst) s.meter.peak = std::max(s.meter.peak, std::abs(v));
        if (timing) {
            const double elapsed = std::chrono::duration<double>(Clock::now() - start).count();
            s.meter.budgetPercent = elapsed * rate * 100 / frames;
        }
    }
    return signal(output);
}
}
