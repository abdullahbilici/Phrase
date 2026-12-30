#include "session.hpp"
#include <algorithm>
#include <cmath>
#include <stdexcept>

namespace phrase {
static_assert(std::atomic<Rig*>::is_always_lock_free);

Session::Session(Rig initial)
    : active(std::make_unique<Rig>(std::move(initial))), sampleRate(active->rate), blend(active->limit),
      length(std::max<std::size_t>(1, std::lround(sampleRate * 0.015))) {
}

Session::~Session() {
    delete pending.load();
    for (auto& slot : retired) delete slot.load();
}

void Session::publish(Rig next) {
    if (next.limit != blend.size() || next.rate != sampleRate) throw std::invalid_argument("Audio format changed");
    auto ready = std::make_unique<Rig>(std::move(next));
    ready->revision=++submitted;
    delete pending.exchange(ready.release());
    for (auto& slot : retired) delete slot.exchange(nullptr);
}

void Session::reset() noexcept {
    active->reset();
    if (fading) fading->reset();
}

std::span<const float> Session::render(std::span<const float> input) noexcept {
    if (input.empty() || input.size() > blend.size()) return {};
    if (!fading && pending.load()) {
        // Reserve a reclamation slot before accepting work. Only the control
        // thread clears slots, so it remains free until this transition ends.
        slot = 0;
        while (slot < retired.size() && retired[slot].load()) ++slot;
        if (slot < retired.size()) {
            auto* next = pending.exchange(nullptr);
            if (active->sameLayout(*next)) {
                active->revision=next->revision;
                active->retarget(*next, length);
                retired[slot].store(next);
            } else {
                fading.swap(active);
                active.reset(next);
                remaining = length;
            }
        }
    }
    auto result = active->render(input);
    if (!fading) return result;
    const auto old = fading->render(input);
    for (std::size_t i = 0; i < input.size(); ++i) {
        if (remaining) --remaining;
        blend[i] = std::lerp(result[i], old[i], float(remaining) / float(length));
    }
    if (!remaining) retired[slot].store(fading.release());
    return {blend.data(), input.size()};
}
}
