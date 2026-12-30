#pragma once
#include "engine/rig.hpp"
#include "pitch.hpp"
#include "output_stream.hpp"
#include <juce_audio_devices/juce_audio_devices.h>
#include <array>
#include <atomic>
#include <chrono>
#include <ctime>

namespace phrase {
class Monitor {
    struct Reading {
        char id[513]{};
        float peak{};
        double dsp{};
        std::array<float,64> wave{};
    };
    struct Snapshot {
        std::array<Reading,257> nodes;
        std::size_t count{};
        bool waves{};
        double dsp{};
        float input{}, output{}, pre{}, overload{};
        std::uint64_t clips{};
        std::uint64_t frames{};
    };
    // The producer and consumer each own one slot. The third holds the latest frame.
    std::unique_ptr<Snapshot[]> slots{new Snapshot[3]{}};
    std::atomic<int> middle{1};
    int readSlot=0, writeSlot=2;
    PitchHistory pitch;
    std::uint64_t frames=0;
    double nextFrame=0, accumulated=0, elapsed=0;
    float dry{}, wet{}, prePeak{}, overload{};
    std::uint64_t clips=0, lastClip=0;
    double hz=0, cpu=0;
    std::clock_t cpuTime=std::clock();
    std::chrono::steady_clock::time_point wall=std::chrono::steady_clock::now();
public:
    std::atomic<float> inputGain{1}, outputGain{0.15f};
    std::atomic<bool> waves{}, configured{};
    juce::AudioIODevice* device=nullptr;
    juce::AudioIODevice* sink=nullptr;
    OutputStream* stream=nullptr;
    void capture(const Rig&, std::span<const float> rawInput, float peak, double seconds, double rate, float pre, unsigned clippedFrames) noexcept;
    juce::var levels(double rate,int block);
    void configure(const juce::var&);
};
// In JUCE CoreAudio a pair backed by different device IDs is a combiner,
// even when both endpoints share a display name. A single-ID pair uses
// the same concrete device type as the unidirectional endpoint.
inline bool separateClocks(juce::AudioIODeviceType& backend,const juce::String& name,
                           juce::AudioIODevice& input) {
    if (backend.getTypeName()!="CoreAudio") return false;
    std::unique_ptr<juce::AudioIODevice> pair(backend.createDevice(name,name));
    auto* device=pair.get();
    return device && typeid(*device)!=typeid(input);
}
juce::var deviceList();
juce::var preview(const juce::var& doc, const juce::String& id, double rate, int block);
}
