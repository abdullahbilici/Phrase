#pragma once
#include "rig.hpp"
#include <string>
#include <utility>

namespace phrase {
struct Stage {
    std::string slot;
    std::string model;
    std::vector<std::pair<std::string,float>> settings{};
};
using Chain = std::vector<Stage>;

// Editable copies. Replacing a model also discards its model-specific values.
Chain factoryChain(std::string_view name);
void replace(Chain& chain, std::string_view slot, std::string_view model);
Rig buildChain(const Chain& chain, double sampleRate, std::size_t maxFrames);
}
