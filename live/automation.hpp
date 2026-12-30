#pragma once
#include "mono.hpp"
#include <juce_core/juce_core.h>
#include <algorithm>
#include <cmath>
#include <vector>

namespace phrase {
// Control thread owns patches and JSON. The audio thread writes only bounded
// numeric events. Its log is read after the take is detached at Stop.
class Automation {
    struct Change { juce::int64 frame; std::size_t revision; float gain; };
    static constexpr std::size_t capacity=16384;
    std::vector<Change> changes{capacity};
    std::size_t count{}, bytes{};
    std::vector<juce::var> patches;
    std::size_t base;
    int block;
    float initialLevel{}, target{};

    static double db(float gain) {
        return std::clamp(20.*std::log10(double(gain)), -60., 12.);
    }
public:
    Automation(const juce::var& patch, int blockSize, std::size_t revision)
        : base(revision), block(blockSize) {
        stage(patch);
    }
    void stage(const juce::var& patch) {
        const auto length=juce::JSON::toString(patch,true).getNumBytesAsUTF8();
        if (!patch.isObject() || bytes+length>12*1024*1024 || patches.size()>=capacity)
            throw std::invalid_argument("Recording edit limit reached. Stop and save the take.");
        patches.push_back(patch);
        bytes+=length;
    }
    void begin(float gain, float level) noexcept {
        target=gain;
        initialLevel=level;
    }
    bool observe(juce::int64 frame, std::size_t revision, float gain) noexcept {
        const auto previous=count ? changes[count-1] : Change{0,base,target};
        if (previous.revision==revision && previous.gain==gain) return true;
        if (count==capacity) return false;
        changes[count++]={frame,revision,gain};
        return true;
    }

    juce::var snapshot(bool finished) const {
        using namespace juce;
        var result(new DynamicObject), hashes(new DynamicObject);
        auto addPatch=[&](var& item, std::size_t revision) {
            const auto& patch=patches.at(revision-base);
            item.getDynamicObject()->setProperty("patch",patch);
            if (const auto* nodes=patch["nodes"].getArray()) {
                for (const auto& node:*nodes) {
                    const auto id=node["model"].toString();
                    const auto hash=modelHash(id.toStdString());
                    if (!hash.empty()) hashes.getDynamicObject()->setProperty(Identifier(id),String(hash));
                }
            }
        };
        addPatch(result,base);
        auto* obj=result.getDynamicObject();
        obj->setProperty("inputGain",db(target));
        obj->setProperty("initialLevel",double(initialLevel));
        obj->setProperty("block",block);
        Array<var> events;
        if (finished) {
            Change previous{0,base,target};
            for (std::size_t i=0; i<count; ++i) {
                const auto event=changes[i];
                var item(new DynamicObject);
                item.getDynamicObject()->setProperty("frame",event.frame);
                if (event.gain!=previous.gain) item.getDynamicObject()->setProperty("inputGain",db(event.gain));
                if (event.revision!=previous.revision) addPatch(item,event.revision);
                events.add(item);
                previous=event;
            }
        }
        obj->setProperty("events",events);
        obj->setProperty("modelHashes",hashes);
        return result;
    }
};
}
