#pragma once
#include "monitor.hpp"
#include "transport.hpp"
#include "engine/session.hpp"
#include "engine/factory.hpp"
#include <juce_core/juce_core.h>

namespace phrase {
juce::var document(const Chain&);
Rig compile(const juce::var& doc, double rate, int block);

class Bridge {
    Session& session;
    Monitor& monitor;
    Transport& transport;
    juce::var current;
    double rate;
    int block;
public:
    Bridge(Session& s, Monitor& m, Transport& t, juce::var initial, double hz, int size)
        : session(s), monitor(m), transport(t), current(std::move(initial)), rate(hz), block(size) {}
    juce::String request(const juce::String& line);
};
}
