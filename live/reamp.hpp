#pragma once
#include "bridge.hpp"
#include "mono.hpp"
#include <algorithm>
#include <array>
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
// Private pipe from desktop/reamp.mjs. A bounded JSON line precedes mono
// native-endian float32 samples. stdout carries only the rendered samples.
inline int reamp() {
#if JUCE_WINDOWS
    if (_setmode(_fileno(stdin), _O_BINARY) == -1 || _setmode(_fileno(stdout), _O_BINARY) == -1)
        throw std::runtime_error("Cannot open binary audio pipes");
#endif
    std::cin.tie(nullptr);
    std::vector<char> line(1024 * 1024 + 1);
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

    constexpr int block = 512;
    installMonoModels(assets.toStdString());
    auto rig = compile(header["patch"], rate, block);
    rig.enableTiming(false);
    rig.reset();
    juce::ScopedNoDenormals guard;
    std::array<float, block> dry;
    const auto finite = [](float value) { return std::isfinite(value); };
    int flush=int(rig.latencySamples()), skip=flush;
    while (remaining || flush) {
        const int count = std::min(block, remaining ? remaining : flush);
        auto input = std::span(dry).first(count);
        if (!remaining) {
            std::fill(input.begin(), input.end(), 0.f);
            flush-=count;
        } else if (!std::cin.read(reinterpret_cast<char*>(input.data()), input.size_bytes())
            || !std::all_of(input.begin(), input.end(), finite))
            throw std::runtime_error("Invalid dry audio");
        const auto wet = rig.render(input);
        if (wet.size() != input.size() || !std::all_of(wet.begin(), wet.end(), finite))
            throw std::runtime_error("Invalid rig output");
        const auto aligned=wet.subspan(std::min(count,skip));
        skip=std::max(0,skip-count);
        if (!aligned.empty() && !std::cout.write(reinterpret_cast<const char*>(aligned.data()), aligned.size_bytes()))
            throw std::runtime_error("Cannot write rig output");
        if (remaining) remaining -= count;
    }
    if (std::cin.peek() != EOF || !std::cin.eof() || !std::cout.flush())
        throw std::runtime_error("Invalid reamp stream");
    return 0;
}
}
