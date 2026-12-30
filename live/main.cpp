#include "bridge.hpp"
#include "mono.hpp"
#include "nux.hpp"
#include "reamp.hpp"
#if JUCE_WINDOWS
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#else
#include <poll.h>
#include <unistd.h>
#endif
#include <juce_audio_devices/juce_audio_devices.h>
#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <csignal>
#include <iostream>
#include <stdexcept>
#include <string>
#include <thread>

namespace {
volatile std::sig_atomic_t quitting = 0;
void interrupt(int) { quitting = 1; }

struct Live final : juce::AudioIODeviceCallback {
    phrase::Session rig;
    phrase::Monitor monitor;
    phrase::Transport transport;
    std::vector<float> raw,scaled,gains;
    std::array<std::vector<float>,2> mix;
    float inLevel=1, outLevel=.15f;
    int startupFrames=0;
    const double rate;
    const int block;
    bool started=false;
    std::atomic<unsigned long long> frames{};
    std::atomic<float> inputPeak{}, rigPeak{};
    std::atomic<bool> failed{};

    Live(const juce::var& doc, double hz, int size, bool offline=false)
        : rig(phrase::compile(doc, hz, size)), transport(hz,offline,&rig), raw(size), scaled(size), gains(size), rate(hz), block(size) {}

    // Device loss is terminal for this host. Only a new selection creates
    // a new Live instance, even when JUCE restarts at the same rate.
    void prepare(double hz, int size) {
        if (failed || hz!=rate || size!=block) {
            failed=true;
            return;
        }
        rig.reset();
    }
    void audioDeviceAboutToStart(juce::AudioIODevice* device) override {
        if (started) failed=true;
        started=true;
        prepare(device->getCurrentSampleRate(),device->getCurrentBufferSizeSamples());
    }
    void audioDeviceStopped() override { failed=true; }
    void audioDeviceError(const juce::String&) override { failed = true; }

    void audioDeviceIOCallbackWithContext(const float* const* in, int inputs,
        float* const* out, int outputs, int count, const juce::AudioIODeviceCallbackContext&) override {
        juce::ScopedNoDenormals guard;
        if (failed || inputs < 1 || !in || !in[0]) {
            for (int ch = 0; ch < outputs; ++ch)
                if (out[ch]) std::fill_n(out[ch], count, 0.f);
            failed = true;
            return;
        }
        float dry = 0, wet = 0;
        for (int offset = 0; offset < count; offset += block) {
            const int n = std::min(block, count - offset);
            const auto begin = std::chrono::steady_clock::now();
            const auto inTarget=monitor.inputGain.load();
            const float initialLevel=inLevel;
            // Keep desktop startup silent until graph adoption and its crossfade have finished.
            if (startupFrames>0 && monitor.configured.load()) startupFrames=std::max(0,startupFrames-n);
            const auto outTarget=startupFrames>0 ? 0.f : monitor.outputGain.load();
            const float alpha=float(1./(.003*rate));
            for (int i=0;i<n;++i) {
                inLevel+=alpha*(inTarget-inLevel);
                raw[i]=in[0][offset+i];
                scaled[i]=raw[i]*inLevel;
            }
            const auto rawInput=std::span<const float>(raw).first(n);
            const auto result = rig.render(std::span(scaled).first(n));

            for (int i = 0; i < n; ++i) {
                dry = std::max(dry, std::abs(scaled[i]));
                const float sample = std::isfinite(result[i]) ? result[i] : 0.f;
                wet = std::max(wet, std::abs(sample));
                outLevel+=alpha*(outTarget-outLevel);
                gains[i]=startupFrames>0 ? 0.f : outLevel;
            }
            float* stereo[]{mix[0].data(),mix[1].data()};
            auto* stream=monitor.stream;
            const float peak=transport.render(rawInput,result,
                std::span(gains).first(n),stream ? stereo : out,stream ? 2 : outputs,stream ? 0 : offset,inTarget,initialLevel);
            if (stream) stream->push(stereo[0],stereo[1],unsigned(n));
            monitor.capture(rig.graph(),rawInput,peak,
                std::chrono::duration<double>(std::chrono::steady_clock::now()-begin).count(),rate,transport.levels().peak,transport.levels().clippedFrames);
        }
        if (dry > inputPeak.load()) inputPeak.store(dry);
        if (wet > rigPeak.load()) rigPeak.store(wet);
        frames.fetch_add(count);
    }
};

struct Sink final : juce::AudioIODeviceCallback {
    Live& live;
    const double hz;
    const int block;
    bool started=false;
    std::atomic<unsigned long long> frames{};
    Sink(Live& host,double rate,int size):live(host),hz(rate),block(size){}
    void audioDeviceAboutToStart(juce::AudioIODevice* d) override {
        if (started || d->getCurrentSampleRate()!=hz || d->getCurrentBufferSizeSamples()!=block)
            live.failed=true;
        started=true;
    }
    void audioDeviceStopped() override { live.failed=true; }
    void audioDeviceError(const juce::String&) override { live.failed=true; }
    void audioDeviceIOCallbackWithContext(const float* const*,int,float* const* out,
        int channels,int count,const juce::AudioIODeviceCallbackContext&) override {
        if (!out || channels<1 || !std::any_of(out,out+channels,[](auto p){return p!=nullptr;})) {
            live.failed=true;
            return;
        }
        if (live.failed) {
            for (int ch=0;ch<channels;++ch) if (out[ch]) std::fill_n(out[ch],count,0.f);
            return;
        }
        juce::ScopedNoDenormals guard;
        live.monitor.stream->pull(out,channels,count);
        frames.fetch_add(count);
    }
};

// Exercise the device callback without opening any microphones or speakers.
int selfTest() {
    for (int size : {64,128,256,512}) {
        auto graph = phrase::buildChain(phrase::factoryChain("mono"),48000,size);
        std::vector<float> x(size);
        double energy=0;
        float highest=0;
        auto start=std::chrono::steady_clock::now();
        for (int pos=0;pos<49152;pos+=size) {
            for (int i=0;i<size;++i) x[i]=.1f*std::sin(juce::MathConstants<double>::twoPi*440*(pos+i)/48000.);
            for (auto v : graph.render(x)) {
                if (!std::isfinite(v)) return 1;
                highest=std::max(highest,std::abs(v));
                energy+=v*v;
            }
        }
        std::cout<<"Mono block "<<size<<" peak "<<highest<<" rms "<<std::sqrt(energy/49152)
                 <<" render ms "<<std::chrono::duration<double,std::milli>(std::chrono::steady_clock::now()-start).count()<<std::endl;
        if (energy<1e-6 || highest>1) return 1;
    }
    // Non-native NAM rates must preserve the output timeline across uneven
    // block boundaries and compensate the other branch while bypassed.
    for (int rate : {44100,88200,96000}) {
        auto chain = phrase::factoryChain("mono");
        auto a = phrase::buildChain(chain,rate,64);
        auto b = phrase::buildChain(chain,rate,127);
        std::array<float,8192> input{}, reference{};
        for (int i=0;i<int(input.size());++i) input[i]=.15f*std::sin(juce::MathConstants<double>::twoPi*440*i/rate);
        for (int i=0;i<int(input.size());i+=64) {
            auto y=a.render(std::span(input).subspan(i,64));
            std::copy(y.begin(),y.end(),reference.begin()+i);
        }
        if (*std::max_element(reference.begin(),reference.end()) < .001f) return 1;
        for (int i=0;i<int(input.size());) {
            const int n=std::min(i%3 ? 8 : 127,int(input.size())-i);
            auto y=b.render(std::span(input).subspan(i,n));
            for (int k=0;k<n;++k)
                if (!std::isfinite(y[k]) || std::abs(y[k]-reference[i+k])>1e-4f) return 1;
            i+=n;
        }
        for (bool reversed : {false,true}) {
            phrase::Rig mix(rate,256);
            auto amp=mix.add(0,"nam-a2");
            mix.setBypass(amp,true);
            mix.setOutput(reversed ? mix.mix(amp,0) : mix.mix(0,amp));
            std::array<float,256> pulse{};
            pulse[0]=1;
            auto y=mix.render(pulse);
            auto delay=std::lround(32*(1+rate/48000.));
            for (int k=0;k<256;++k) if (y[k] != (k==delay ? 1.f : 0.f)) return 1;
        }
    }
    {
        Live live(phrase::document({}),48000,64,true);
        live.outLevel=.001f;
        live.monitor.outputGain=.001f;
        live.transport.request(juce::JSON::parse(R"({"action":"config","click":true})"));
        std::array<float,64> input{},output{};
        input.fill(.5f);
        const float* in[]{input.data()};
        float* out[]{output.data()};
        live.prepare(48000,64);
        live.audioDeviceIOCallbackWithContext(in,1,out,1,64,{});
        if (output.back()==0 || *std::max_element(output.begin(),output.end())>.001f) return 1;
        live.audioDeviceStopped();
        live.prepare(48000,64);
        live.audioDeviceIOCallbackWithContext(in,1,out,1,64,{});
        if (!live.failed || output!=std::array<float,64>{}) return 1;
    }
    {
        // No device access: run both callbacks at different sizes and clocks,
        // then simulate loss of the input with sound still queued.
        Live live(phrase::document({}),48000,64,true);
        phrase::OutputStream stream(48000,44100,64,128);
        for (auto& side:live.mix) side.resize(64);
        live.monitor.stream=&stream;
        Sink sink(live,44100,128);
        std::array<float,151> x;
        x.fill(.5f);
        std::array<float,128> y{};
        const float* in[]{x.data()};
        float* out[]{y.data(),nullptr};
        for (int k=0;k<5;++k) {
            live.audioDeviceIOCallbackWithContext(in,1,nullptr,0,151,{});
            sink.audioDeviceIOCallbackWithContext(nullptr,0,out,2,128,{});
        }
        if (live.failed || live.frames!=755 || sink.frames!=640 || y.back()<.07f) return 1;
        live.audioDeviceStopped();
        sink.audioDeviceIOCallbackWithContext(nullptr,0,out,2,128,{});
        if (y!=std::array<float,128>{}) return 1;
    }
    // Silencing the rig below the pitch gate must not hide a played note.
    // Compare the entire pitch history, including the input gain ramp.
    juce::String referencePitches;
    for (int db : {0, -40, 12}) {
        Live live(phrase::document({}), 48000, 64);
        live.monitor.configure(juce::JSON::parse("{\"inputGain\":" + juce::String(db) + "}"));
        std::array<float,64> input{}, output{};
        const float* in[]{input.data()};
        float* out[]{output.data()};
        for (int k=0; k<150; ++k) {
            for (int i=0; i<64; ++i)
                input[i]=.02f*std::sin(juce::MathConstants<double>::twoPi*440*(64*k+i)/48000.);
            live.audioDeviceIOCallbackWithContext(in,1,out,1,64,{});
        }
        const auto meters=live.monitor.levels(48000,64);
        const auto pitches=juce::JSON::toString(meters["pitches"]);
        if (!db) referencePitches=pitches;
        if (std::abs(double(meters["hz"])-440)>.5 || pitches!=referencePitches) return 1;
        const double expected=.02*juce::Decibels::decibelsToGain(double(db));
        if (std::abs(double(meters["input"])/expected-1)>.001 ||
            std::abs(double(meters["output"])/(.15*expected)-1)>.001) return 1;
    }
    // A hot rig can be attenuated cleanly. The meter follows the actual
    // output, while rigPeak retains the untrimmed level.
    for (float gain : {.25f, 1.f}) {
        Live live(phrase::document({}), 48000, 64);
        live.outLevel = gain;
        live.monitor.outputGain = gain;
        std::array<float,64> input{}, output{};
        for (int i=0; i<64; ++i) input[i] = i % 2 ? -2.f : 2.f;
        const float* in[]{input.data()};
        float* out[]{output.data()};
        for (int k=0; k<13; ++k)
            live.audioDeviceIOCallbackWithContext(in,1,out,1,64,{});
        const float expected = gain == .25f ? .5f : 1.f;
        auto meters=live.monitor.levels(48000,64);
        if (live.rigPeak != 2.f || double(meters["output"]) != expected ||
            double(meters["preClip"])!=gain*2 ||
            double(meters["clipPeak"])!=(gain==1 ? 2 : 0) ||
            int(meters["clippedFrames"])!=(gain==1 ? 832 : 0)) return 1;
        for (int i=0; i<64; ++i)
            if (output[i] != (i % 2 ? -expected : expected)) return 1;
    }
    for (auto name : {"clean", "rhythm", "lead"}) {
        Live live(phrase::document(phrase::factoryChain(name)), 48000, 64);
        std::array<float, 151> input{}, left{}, right{};
        input.fill(.15f);
        const float* in[]{input.data()};
        float* out[]{left.data(), right.data()};
        live.audioDeviceIOCallbackWithContext(in, 1, nullptr, 0, 64, {});
        if (live.frames != 64 || live.inputPeak <= 0 || live.rigPeak <= 0) return 1;
        live.audioDeviceIOCallbackWithContext(in, 1, out, 2, 151, {});
        if (live.frames != 215 || left != right || live.failed || left.back() == 0) return 1;
        for (float v : left) if (!std::isfinite(v) || std::abs(v) > .15f) return 1;
        live.monitor.waves=true;
        for(int k=0;k<100;++k){
            for(int i=0;i<64;++i) input[i]=.2f*std::sin(juce::MathConstants<double>::twoPi*440*(64*k+i)/48000.);
            live.audioDeviceIOCallbackWithContext(in,1,out,2,64,{});
        }
        auto measured=live.monitor.levels(48000,64);
        if (std::abs(double(measured["hz"])-440)>.5 || measured["nodes"][0]["wave"].size()!=64 ||
            double(measured["input"])<.19 || double(measured["output"])<=0) return 1;
        live.monitor.waves=false;
        if (live.monitor.levels(48000,64)["nodes"][0]["wave"].size()!=0) return 1;
        live.audioDeviceIOCallbackWithContext(nullptr, 0, out, 2, 151, {});
        if (!live.failed || left != right || left != std::array<float,151>{}) return 1;
    }
    return 0;
}

// Poll the parent process pipe on the control thread without stalling JUCE events.
bool readCommands(phrase::Bridge& bridge, std::string& buffered) {
    char bytes[16384];
#if JUCE_WINDOWS
    auto handle = GetStdHandle(STD_INPUT_HANDLE);
    DWORD available = 0, n = 0;
    if (!PeekNamedPipe(handle,nullptr,0,nullptr,&available,nullptr)) return false;
    if (!available) return true;
    if (!ReadFile(handle,bytes,sizeof bytes,&n,nullptr) || !n) return false;
#else
    pollfd fd{STDIN_FILENO,POLLIN,0};
    if (poll(&fd,1,0) <= 0) return true;
    const auto n = read(STDIN_FILENO,bytes,sizeof bytes);
    if (n <= 0) return false;
#endif
    buffered.append(bytes,n);
    while (true) {
        const auto end = buffered.find('\n');
        if (end == std::string::npos) break;
        std::cout << bridge.request(juce::String::fromUTF8(buffered.data(),int(end))) << std::endl;
        buffered.erase(0,end+1);
    }
    return buffered.size() <= 1024*1024;
}

void printLevel(const char* label, float peak) {
    std::cout << label << " " << juce::Decibels::toString(juce::Decibels::gainToDecibels(peak), 1)
              << "    ";
}
}

#ifdef PHRASE_TRANSPORT_TEST
int transportTest();
#endif

#if JUCE_WINDOWS && defined(_MSC_VER)
int wmain(int argc, wchar_t** args) try {
    // Node supplies UTF-16 device names and model paths. Narrow argv would
    // already have lost characters outside the Windows system code page.
    std::vector<std::string> argv;
    for (int i=0;i<argc;++i) argv.push_back(juce::String(args[i]).toStdString());
#else
int main(int argc, char** argv) try {
#endif
    if (argc == 2 && std::string(argv[1]) == "--reamp") return phrase::reamp();
#ifdef PHRASE_TRANSPORT_TEST
    if (argc==2 && std::string(argv[1])=="--transport-test") return transportTest();
#endif
    juce::String input = "NUX NGA-8BT", output;
    std::string preset = "clean", assets;
    int seconds = 0, block = 64, rate = 48000, outputRate = 0, channel = 1;
    bool pedal=false, startMuted=false;
    bool list = false, control = false, offline = false;
    for (int i = 1; i < argc; ++i) {
        const std::string key(argv[i]);
        if (key == "--self-test") { phrase::installMonoModels({}); return selfTest(); }
        if (key == "--bridge") { control = true; continue; }
        if (key == "--offline") { offline = true; continue; }
        if (key == "--start-muted") { startMuted=true; continue; }
        if (key == "--nux-pedal") { pedal=true; continue; }
        if (key == "--list") { list = true; continue; }
        if (key == "--help") {
            std::cout << "phrase_live [--list] [--input NAME] [--output NAME] [--rig clean|rhythm|lead|mono] [--assets DIR]"
                         " [--channel N] [--rate Hz] [--output-rate Hz] [--nux-pedal] [--block 64|128|256|512] [--seconds N] [--bridge [--offline] [--start-muted]]\nDefault: NUX NGA-8BT, input only.\n";
            return 0;
        }
        if (++i >= argc) throw std::invalid_argument("Missing option value");
        if (key == "--input") input = juce::String(std::string(argv[i]));
        else if (key == "--output") output = juce::String(std::string(argv[i]));
        else if (key == "--assets") assets = argv[i];
        else if (key == "--rig") preset = argv[i];
        else if (key == "--seconds") seconds = std::stoi(argv[i]);
        else if (key == "--channel") channel=std::stoi(argv[i]);
        else if (key == "--rate") rate=std::stoi(argv[i]);
        else if (key == "--output-rate") outputRate=std::stoi(argv[i]);
        else if (key == "--block") block = std::stoi(argv[i]);
        else throw std::invalid_argument("Unknown option. Use --help.");
    }
    if (rate<44100 || rate>96000 || channel<1 || seconds < 0 || (block != 64 && block != 128 && block != 256 && block != 512))
        throw std::invalid_argument("Invalid duration or block size. Use --help.");
    phrase::installMonoModels(assets);
    auto doc = phrase::document(phrase::factoryChain(preset));
    juce::ScopedJuceInitialiser_GUI init;
    if (pedal && (offline || input!="NUX NGA-8BT"))
        throw std::invalid_argument("Pedal mode requires NUX NGA-8BT");
    if (offline) {
        if (!control) throw std::invalid_argument("--offline requires --bridge");
        Live live(doc,rate,block,true);
        phrase::Bridge bridge(live.rig,live.monitor,live.transport,doc,rate,block);
        std::vector<float> silence(block);
        std::string line;
        while (std::getline(std::cin,line)) {
            const auto response = bridge.request(juce::String::fromUTF8(line.c_str()));
            const float* inputBuffer[]{silence.data()};
            for (int i=0; i<960; i+=block)
                live.audioDeviceIOCallbackWithContext(inputBuffer,1,nullptr,0,std::min(block,960-i),{});
            std::cout << response << std::endl;
        }
        return 0;
    }
    juce::AudioDeviceManager manager;
    bool split=false;
    std::unique_ptr<juce::AudioIODevice> device,sink;
    for (auto* backend : manager.getAvailableDeviceTypes()) {
        backend->scanForDevices();
        const auto ins = backend->getDeviceNames(true);
        const auto outs = backend->getDeviceNames(false);
        if (list) {
            std::cout << backend->getTypeName() << "\n";
            for (const auto& name : ins) std::cout << "  Input: " << name << "\n";
            for (const auto& name : outs) std::cout << "  Output: " << name << "\n";
        } else if (ins.contains(input) && (output.isEmpty() || outs.contains(output))) {
            split=output.isNotEmpty() && input!=output;
            if (input==output) {
                std::unique_ptr<juce::AudioIODevice> probe(backend->createDevice({},input));
                split=probe && phrase::separateClocks(*backend,input,*probe);
                if (!split && outputRate && outputRate!=rate)
                    throw std::invalid_argument("One audio device requires a shared rate");
            }
            if (split) {
                sink.reset(backend->createDevice(output,{}));
                if (!sink) continue;
            }
            device.reset(backend->createDevice(split ? juce::String() : output,input));
            if (device) break;
        }
    }
    if (list) return 0;
    if (!device) throw std::runtime_error("Requested devices unavailable. Use --list to check exact names.");
    juce::BigInteger ins, outs;
    if (channel>device->getInputChannelNames().size()) throw std::runtime_error("Input channel unavailable");
    ins.setBit(channel-1);
    auto* destination=split ? sink.get() : device.get();
    if (output.isNotEmpty()) outs.setRange(0,std::min(2,destination->getOutputChannelNames().size()),true);
    const auto error=device->open(ins,split ? juce::BigInteger{} : outs,rate,block);
    if (error.isNotEmpty()) throw std::runtime_error(error.toStdString());
    if (split) {
        const auto rates=sink->getAvailableSampleRates();
        if (!outputRate) {
            for (const int preferred:{48000,rate,44100,96000,88200})
                if (rates.contains(preferred)) { outputRate=preferred; break; }
        }
        if (outputRate<44100 || outputRate>96000 || !rates.contains(outputRate))
            throw std::runtime_error("Requested output sample rate unavailable");
        const auto sizes=sink->getAvailableBufferSizes();
        int closest=0;
        for (int n:sizes)
            if (n>0 && n<=8192 && (!closest || std::abs(n-block)<std::abs(closest-block))) closest=n;
        if (!closest) closest=sink->getDefaultBufferSize();
        const auto e=sink->open({},outs,outputRate,closest);
        if (e.isNotEmpty()) throw std::runtime_error(e.toStdString());
    }
    if (!device->getActiveInputChannels()[channel-1] || (output.isNotEmpty() && destination->getActiveOutputChannels().isZero()))
        throw std::runtime_error("Requested channels unavailable.");
    const int actual=device->getCurrentBufferSizeSamples();
    const int playback=destination->getCurrentBufferSizeSamples();
    if (actual<=0 || actual>8192 || playback<=0 || playback>8192)
        throw std::runtime_error("Invalid device buffer size.");
    if (device->getCurrentSampleRate()!=rate || destination->getCurrentSampleRate()!=(split ? outputRate : rate))
        throw std::runtime_error("Audio device changed sample rate.");
    Live live(doc,rate,actual);
    std::unique_ptr<phrase::OutputStream> stream;
    Sink player(live,outputRate,playback);
    if (split) {
        stream=std::make_unique<phrase::OutputStream>(rate,outputRate,actual,playback);
        for (auto& channel:live.mix) channel.resize(actual);
        live.monitor.stream=stream.get();
    }
    if (output.isNotEmpty()) live.monitor.sink=destination;
    if (startMuted) {
        live.outLevel=0;
        live.startupFrames=int(live.rate*.02)+actual;
    }
    live.monitor.device=device.get();
    phrase::Bridge bridge(live.rig,live.monitor,live.transport,doc,live.rate,actual);
    phrase::NuxRoute route;
    std::string buffered;
    std::signal(SIGINT,interrupt);
    std::signal(SIGTERM,interrupt);
    std::cerr << input << " [" << channel << "] -> " << preset << " -> "
              << (output.isEmpty() ? juce::String("meters only") : output)
              << " | " << live.rate << " Hz | " << actual << " frames | Ctrl+C to stop\n" << std::flush;
    if (pedal) route.start();
    struct StopAudio {
        juce::AudioIODevice& device;
        juce::AudioIODevice* sink;
        ~StopAudio() {
            if (sink) { sink->stop(); sink->close(); }
            device.stop(); device.close();
        }
    } stop{*device,sink.get()};
    device->start(&live);
    if (sink) sink->start(&player);
    const auto start = std::chrono::steady_clock::now();
    // WAV decoding, writer shutdown and pipe I/O can stall the control thread.
    // Keep the routing check independent and mute directly on failure.
    std::atomic<bool> unsafeRoute{};
    std::thread watchdog;
    const juce::ScopeGuard muteBeforeJoin{[&] {
        live.failed=true;
        if (watchdog.joinable()) watchdog.join();
    }};
    if (pedal) watchdog=std::thread([&] {
        using namespace std::chrono_literals;
        auto next=start+1s;
        while (!live.failed) {
            if (std::chrono::steady_clock::now()<next) {
                std::this_thread::sleep_for(10ms);
                continue;
            }
            next=std::chrono::steady_clock::now()+1s;
            try {
                if (route.safe()) continue;
            } catch (...) {}
            unsafeRoute=true;
            live.failed=true;
        }
    });
    auto last = start, lastOutput=start;
    unsigned long long previousOutput=0;
    unsigned long long previous = 0;
    while (!quitting && !live.failed && device->isPlaying()) {
        if (!juce::MessageManager::getInstance()->runDispatchLoopUntil(control ? 3 : 125)) break;
        const auto now = std::chrono::steady_clock::now();
        const auto frames = live.frames.load();
        if (frames != previous) last = now;
        if (now - last > std::chrono::seconds(2)) { live.failed = true; break; }
        previous = frames;
        if (sink) {
            auto n=player.frames.load();
            if (n!=previousOutput) lastOutput=now;
            previousOutput=n;
            if (!sink->isPlaying() || now-lastOutput>std::chrono::seconds(2)) {
                live.failed=true;
                break;
            }
        }
        if (control) {
            if (!readCommands(bridge,buffered)) break;
        } else {
            std::cout << "\r";
            printLevel("Input",live.inputPeak.exchange(0));
            printLevel("Rig",live.rigPeak.exchange(0));
            std::cout << "Frames " << frames << "   " << std::flush;
        }
        if (seconds && now - start >= std::chrono::seconds(seconds)) break;
    }
    if (unsafeRoute) throw std::runtime_error("NUX routing changed");
    const bool ok = !live.failed && live.frames > 0 && device->isPlaying();

    if (!control) std::cout << "\n";
    if (!ok) throw std::runtime_error("Audio stopped. Check input and output connections and microphone access.");
    return 0;
} catch (const std::exception& error) {
    std::cerr << error.what() << "\n";
    return 1;
}
