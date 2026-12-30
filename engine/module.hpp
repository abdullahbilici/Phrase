#pragma once
#include <cstddef>
#include <memory>
#include <functional>
#include <string>
#include <span>
#include <string_view>
#include <vector>

namespace phrase {
struct Parameter {
    std::string_view id, name, unit;
    float minimum, maximum, initial;
    bool ramp = true;
};

class Processor {
public:
    virtual ~Processor() = default;
    virtual void prepare(double sampleRate, std::size_t maxFrames) = 0;
    // Also called when bypass settles. Invalidate large buffers in constant time.
    virtual void reset() noexcept = 0;
    // Only report processing latency, never musical delays or reverb tails.
    virtual std::size_t latencySamples() const noexcept { return 0; }
    // Short latency buffers may need live input to avoid holes on re-enable.
    virtual bool trackDuringBypass() const noexcept { return false; }
    // External processors with costly resets can drain on silence during bypass.
    virtual bool drainOnBypass() const noexcept { return false; }
    // Mono, in-place. Parameter values follow descriptor order and use physical units.
    virtual void process(std::span<float> samples, std::span<const float> values) noexcept = 0;
};

struct Model {
    std::string id, name;
    std::string_view category;
    std::vector<Parameter> parameters;
    std::function<std::unique_ptr<Processor>()> create;
};

using Catalog = std::vector<Model>;
// Optional host models must be installed before the first graph is built.
void installHostModels(Catalog models);
const Catalog& catalog();
}
