#pragma once
#include "engine/module.hpp"
#include <string>

namespace phrase {
using Node = std::size_t;
struct Meter {
    float peak{};
    double budgetPercent{}; // Elapsed wall time as a share of this block's duration.
};

// One owner. Build while stopped, then change controls on the render thread
// between blocks. Sources must exist before their consumers, preventing cycles.
class Rig {
public:
    static constexpr Node input = 0;
    Rig(double sampleRate, std::size_t maxFrames);
    Node add(Node source, std::string_view modelId);
    Node split(Node source);
    Node mix(Node a, Node b, float balance = 0.5f);
    void identify(Node node, std::string id);
    void setOutput(Node source);
    void setParameter(Node node, std::string_view id, float value);
    void setBypass(Node node, bool bypass);
    void setMute(Node node, bool mute);
    void setBalance(Node mixer, float balance);
    void enableTiming(bool enabled) noexcept { timing = enabled; }
    Meter meter(Node node) const { return steps.at(node).meter; }
    std::size_t size() const noexcept { return steps.size(); }
    std::string_view id(Node node) const noexcept { return node == input ? "input" : std::string_view(steps[node].id); }
    std::size_t latencySamples() const noexcept { return steps[output].latency; }
    void reset() noexcept;

    // Views remain valid until the next render or topology change.
    std::span<const float> render(std::span<const float> mono) noexcept;
    std::span<const float> signal(Node node) const noexcept;

private:
    friend class Session;
    std::size_t revision{};
    bool sameLayout(const Rig&) const noexcept;
    void retarget(Rig&, std::size_t samples) noexcept;
    enum class Kind { source, effect, splitter, mixer };
    struct Step {
        Kind kind{};
        Node a{}, b{};
        const Model* model{};
        std::unique_ptr<Processor> processor;
        std::vector<float> values, data;
        float balance{};
        bool bypass{}, mute{};
        std::string id;
        std::vector<float> targets;
        float targetBalance{}, wet{1}, volume{1};
        std::size_t ramp{}, latency{}, cursor{};
        std::vector<float> alignment;
        bool delaySecond{};
        Meter meter{};
    };
    Node append(Step step);
    double rate;
    std::size_t limit, frames{};
    Node output{};
    bool timing{};
    std::vector<Step> steps;
};
}
