#pragma once
#include <juce_core/juce_core.h>
#include <memory>
#include <span>

namespace phrase {
class Session;
class Transport {
    struct Impl;
    std::unique_ptr<Impl> impl;
public:
    explicit Transport(double rate, bool offline = false, Session* session = nullptr);
    bool allowsLatency(std::size_t samples) const noexcept;
    struct Levels { float peak{}; unsigned clippedFrames{}; };
    Levels levels() const noexcept;
    ~Transport();
    // One control thread. Offline requests run between render calls.
    juce::var request(const juce::var&);
    // One audio thread. Gains include startup mute and per-sample smoothing.
    float render(std::span<const float> dry, std::span<const float> wet,
                std::span<const float> gains, float* const* out, int channels, int offset) noexcept;
};
}
