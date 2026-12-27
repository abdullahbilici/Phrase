#include "factory.hpp"
#include <stdexcept>

namespace phrase {
Chain factoryChain(std::string_view name) {
    if (name == "mono") return {
        {"amp","nam-a2",{{"gain",-18},{"master",7}}},
        {"cab","cab-ir"}
    };
    if (name == "clean") return {
        {"gate","noise-gate"}, {"comp","compressor"},
        {"amp","clean-amp"}, {"cab","open-1x12"},
        {"eq","three-band-eq",{{"treble",1.5f}}},
        {"mod","chorus"}, {"delay","digital-delay",{{"time",235},{"mix",12}}},
        {"verb","room-reverb",{{"mix",15}}}
    };
    if (name == "rhythm") return {
        {"gate","noise-gate"}, {"drive","hard-distortion",{{"drive",16}}},
        {"amp","crunch-amp",{{"gain",10}}}, {"cab","closed-4x12"},
        {"eq","three-band-eq",{{"bass",-2},{"middle",1}}},
        {"verb","room-reverb",{{"mix",8}}}
    };
    if (name == "lead") return {
        {"gate","noise-gate"}, {"comp","compressor"},
        {"drive","soft-overdrive",{{"drive",17}}},
        {"amp","crunch-amp"}, {"cab","closed-4x12"},
        {"eq","three-band-eq",{{"middle",3}}},
        {"delay","tape-delay",{{"time",360},{"feedback",32},{"mix",22}}},
        {"verb","hall-reverb",{{"mix",18}}}
    };
    throw std::invalid_argument("Unknown rig. Choose clean, rhythm, lead or mono (live host).");
}

void replace(Chain& chain, std::string_view slot, std::string_view model) {
    for (auto& stage : chain) {
        if (stage.slot != slot) continue;
        for (const auto& m : catalog()) {
            if (m.id != model) continue;
            stage.model = model;
            stage.settings.clear();
            return;
        }
        throw std::invalid_argument("Unknown replacement model");
    }
    throw std::invalid_argument("Slot not found in this rig");
}

Rig buildChain(const Chain& chain, double sampleRate, std::size_t maxFrames) {
    Rig rig(sampleRate, maxFrames);
    auto node = Rig::input;
    for (const auto& stage : chain) {
        node = rig.add(node, stage.model);
        for (const auto& [id, value] : stage.settings) rig.setParameter(node, id, value);
    }
    rig.setOutput(node);
    return rig;
}
}
