#pragma once
#include <juce_audio_devices/juce_audio_devices.h>
#include <chrono>
#include <condition_variable>
#include <mutex>
#include <stdexcept>

namespace phrase {
// Only changes temporary controls. The device never receives a preset write.
class NuxRoute final : private juce::MidiInputCallback {
    unsigned char expected{};
    std::mutex mutex;
    std::condition_variable changed;
    std::vector<unsigned char> reply;
    std::unique_ptr<juce::MidiOutput> out;
    std::unique_ptr<juce::MidiInput> in;
    int preset=-1, master=-1, mode=-1;
    bool changedMaster=false, changedMode=false;

    void handleIncomingMidiMessage(juce::MidiInput*, const juce::MidiMessage& msg) override {
        auto* data = msg.getRawData();
        const int n = msg.getRawDataSize();
        if (n < 6 || data[0]!=240 || data[1]!=67 || data[2]!=88 || data[3]!=112 || data[n-1]!=247) return;
        std::lock_guard lock(mutex);
        if(data[4]!=expected) return;
        reply.assign(data,data+n);
        changed.notify_one();
    }
    std::vector<unsigned char> query(unsigned char kind) {
        std::unique_lock lock(mutex);
        expected=kind;
        reply.clear();
        const unsigned char bytes[]{67,88,112,kind,2};
        // CoreMIDI may still be setting up the endpoint during the first request.
        // Retry read-only queries only. Never repeat a control change.
        for (int attempt=0; attempt<2; ++attempt) {
            lock.unlock();
            out->sendMessageNow(juce::MidiMessage::createSysExMessage(bytes,5));
            lock.lock();
            if (changed.wait_for(lock,std::chrono::milliseconds(650),[&]{
                return reply.size() >= (kind==20 ? 29u : 136u);
            })) return reply;
        }
        return {};
    }
    void cc(int number,int value) {
        out->sendMessageNow(juce::MidiMessage::controllerEvent(1,number,value));
        juce::Thread::sleep(80);
    }
public:
    void start() {
        for (auto d : juce::MidiOutput::getAvailableDevices())
            if (d.name.contains("NUX NGA-8BT")) {out=juce::MidiOutput::openDevice(d.identifier); break;}
        for (auto d : juce::MidiInput::getAvailableDevices())
            if (d.name.contains("NUX NGA-8BT")) {in=juce::MidiInput::openDevice(d.identifier,this); break;}
        if (!in || !out) throw std::runtime_error("NUX MIDI unavailable");
        in->start();
        auto system=query(20), patch=query(12);
        if (system.empty() || patch.empty())
            throw std::runtime_error("NUX MIDI timed out. Reconnect USB and try again.");
        if (patch[6]>6 || patch[35]>100)
            throw std::runtime_error("Unexpected NUX preset or master level");
        if (system[23]>1)
            throw std::runtime_error("Use Normal or Dry Out routing on the NUX");
        mode=system[23]; master=patch[35]; preset=patch[6];
        if (master!=0) {
            changedMaster=true;
            cc(24,0);
            auto check=query(12);
            if (check.empty() || check[6]!=preset || check[35]!=0)
                throw std::runtime_error("Cannot verify NUX direct mute");
        }
        if (mode!=0) {changedMode=true; cc(88,0);}
        if (!safe()) throw std::runtime_error("Cannot verify NUX Dry Out");
    }
    bool safe() {
        auto system=query(20), patch=query(12);
        return !system.empty() && system[23]==0 && !patch.empty() && patch[6]==preset && patch[35]==0;
    }
    ~NuxRoute() override {
        if (changedMode) {
            auto now=query(20);
            if (!now.empty() && now[23]==0) cc(88,mode);
        }
        if (changedMaster) {
            auto now=query(12);
            if (!now.empty() && now[6]==preset && now[35]==0) cc(24,master);
        }
        if (in) in->stop();
    }
};
}
