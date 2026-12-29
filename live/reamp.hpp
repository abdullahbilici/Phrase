#pragma once
#include "bridge.hpp"
#include "mono.hpp"
#include <algorithm>
#include <juce_audio_basics/juce_audio_basics.h>
#include <cmath>
#include <cstdio>
#include <iostream>
#include <stdexcept>
#include <vector>
#if JUCE_WINDOWS
#include <fcntl.h>
#include <io.h>
#endif

namespace phrase {
inline void renderSnapshot(const juce::var& snapshot,int rate,int remaining,
                           std::istream& source,std::ostream& destination) {
    using namespace juce;
    const auto blockSize=snapshot.getProperty("block",512);
    const int block=blockSize;
    const auto hashes=snapshot.getProperty("modelHashes",var(new DynamicObject));
    if (!blockSize.isInt() || block<1 || block>8192 || !hashes.isObject())
        throw std::invalid_argument("Invalid rig snapshot");
    const auto number=[](const var& value,float low,float high) {
        if (!(value.isInt() || value.isDouble()) || !(float(value)>=low && float(value)<=high))
            throw std::invalid_argument("Invalid recording gain");
        return float(value);
    };
    auto gain=[&](const var& db) { return Decibels::decibelsToGain(number(db,-60,12)); };
    float target=gain(snapshot.getProperty("inputGain",0));
    float level=number(snapshot.getProperty("initialLevel",double(target)),0,4);
    const float alpha=float(1./(.003*rate));
    const auto events=snapshot.getProperty("events",Array<var>{});
    if (!events.isArray() || events.size()>16384)
        throw std::invalid_argument("Invalid recording events");
    int previous=0;
    for (const auto& event:*events.getArray()) {
        const auto& frame=event["frame"];
        if (!frame.isInt() || int(frame)<previous || int(frame)>=remaining
            || !(event.hasProperty("inputGain") || event.hasProperty("patch")))
            throw std::invalid_argument("Invalid recording edit");
        previous=int(frame);
    }
    auto graph=[&](const var& patch) {
        if (const auto* nodes=patch["nodes"].getArray()) {
            for (const auto& node:*nodes) {
                const auto model=node["model"].toString();
                if (model.isNotEmpty() && hashes.hasProperty(Identifier(model))
                    && modelHash(model.toStdString())!=hashes[Identifier(model)].toString().toStdString())
                    throw std::invalid_argument("Model file changed or missing: "+model.toStdString());
            }
        }
        auto next=compile(patch,rate,block);
        next.enableTiming(false);
        next.reset();
        return next;
    };
    Session rig(graph(snapshot["patch"]));
    juce::ScopedNoDenormals guard;
    std::vector<float> dry(block);
    const auto finite = [](float value) { return std::isfinite(value); };
    const auto latency=rig.graph().latencySamples();
    int flush=int(latency), skip=flush, position=0, index=0;
    while (remaining || flush) {
        while (index<events.size() && int(events[index]["frame"])==position) {
            const auto& event=events[index++];
            if (event.hasProperty("inputGain")) target=gain(event["inputGain"]);
            if (event.hasProperty("patch")) {
                auto next=graph(event["patch"]);
                if (next.latencySamples()!=latency)
                    throw std::invalid_argument("Recording edit changes latency");
                rig.publish(std::move(next));
            }
        }
        int count=std::min(block, remaining ? remaining : flush);
        if (index<events.size()) count=std::min(count,int(events[index]["frame"])-position);
        auto input = std::span(dry).first(count);
        if (!remaining) {
            std::fill(input.begin(), input.end(), 0.f);
            flush-=count;
        } else if (!source.read(reinterpret_cast<char*>(input.data()), input.size_bytes())
            || !std::all_of(input.begin(), input.end(), finite))
            throw std::runtime_error("Invalid dry audio");
        for (auto& sample:input) {
            level+=alpha*(target-level);
            sample*=level;
        }
        position+=count;
        const auto wet = rig.render(input);
        if (wet.size() != input.size() || !std::all_of(wet.begin(), wet.end(), finite))
            throw std::runtime_error("Invalid rig output");
        const auto aligned=wet.subspan(std::min(count,skip));
        skip=std::max(0,skip-count);
        if (!aligned.empty() && !destination.write(reinterpret_cast<const char*>(aligned.data()), aligned.size_bytes()))
            throw std::runtime_error("Cannot write rig output");
        if (remaining) remaining -= count;
    }
}

// Private pipe from desktop/reamp.mjs. A bounded JSON line precedes mono
// native-endian float32 samples. stdout carries only the rendered samples.
inline int reamp() {
#if JUCE_WINDOWS
    if (_setmode(_fileno(stdin), _O_BINARY) == -1 || _setmode(_fileno(stdout), _O_BINARY) == -1)
        throw std::runtime_error("Cannot open binary audio pipes");
#endif
    std::cin.tie(nullptr);
    std::vector<char> line(16 * 1024 * 1024 + 1);
    juce::var header;
    if (!std::cin.getline(line.data(), line.size()) || std::cin.eof()
        || !juce::CharPointer_UTF8::isValidString(line.data(), int(std::cin.gcount()))
        || juce::JSON::parse(juce::String::fromUTF8(line.data()), header).failed()
        || !header.isObject() || !header["assets"].isString()
        || !header["rate"].isInt() || !header["frames"].isInt())
        throw std::invalid_argument("Invalid reamp header");

    const int rate = header["rate"];
    int remaining = header["frames"];
    const auto assets = header["assets"].toString();
    if (!juce::File::isAbsolutePath(assets) || rate < 44100 || rate > 96000
        || remaining <= 0 || remaining > 128 * 1024 * 1024)
        throw std::invalid_argument("Invalid reamp settings");

    installMonoModels(assets.toStdString());
    renderSnapshot(header.getProperty("snapshot",header),rate,remaining,std::cin,std::cout);
    if (std::cin.peek() != EOF || !std::cin.eof() || !std::cout.flush())
        throw std::runtime_error("Invalid reamp stream");
    return 0;
}
}
