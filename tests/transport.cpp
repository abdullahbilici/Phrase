#include "check.hpp"
#include "live/transport.hpp"
#include "live/reamp.hpp"
#include <chrono>
#include <sstream>
#include <cstring>
#include <juce_audio_formats/juce_audio_formats.h>
#include <thread>
#include <filesystem>
#include <utility>
#if JUCE_MAC || JUCE_LINUX
#include <csignal>
#include <sys/resource.h>
#endif

namespace {
using namespace juce;
using phrase::test::expect;
void verify(const File& file,const std::vector<float>& samples) {
    std::unique_ptr<AudioFormatReader> r(WavAudioFormat().createReaderFor(file.createInputStream().release(),true));
    expect(r && r->numChannels==1 && r->sampleRate==48000 &&
           std::cmp_equal(r->lengthInSamples,samples.size()),"Wrong take format or length");
    AudioBuffer<float> b(1,int(samples.size()));
    expect(r->read(&b,0,b.getNumSamples(),0,true,false),"Unreadable take");
    expect(std::equal(samples.begin(),samples.end(),b.getReadPointer(0)),"Misaligned or contaminated take");
}
}

int transportTest() {
    using namespace juce;
    auto temp=[]{
        auto name=std::filesystem::temp_directory_path()/(Uuid().toString().toStdString()+".wav");
        return TemporaryFile(File(),File(String(name.c_str())));
    };
    auto dry=temp(),wet=temp();
    phrase::Transport t(48000,true);
    auto run=[&](String action,var msg=var(new DynamicObject)){
        msg.getDynamicObject()->setProperty("action",action);
        return t.request(msg);
    };
    auto layer=[&](String name){
        var msg(new DynamicObject);
        msg.getDynamicObject()->setProperty("command",name);
        return run("loop",msg);
    };
    auto record=JSON::parse("{}");
    record.getDynamicObject()->setProperty("dryPath",dry.getFile().getFullPathName());
    record.getDynamicObject()->setProperty("wetPath",wet.getFile().getFullPathName());
    std::vector<float> raw(48000),fx(48000),mix(48000),gain(48000,1.f);
    for (int i=0;i<48000;++i) {
        raw[i]=i%2?.125f:-.5f;
        fx[i]=.25f;
    }
    // Exercise the same bridge adoption, gain smoothing, recording and replay
    // as a live callback. A superseded patch must never reach the timeline.
    {
        phrase::installMonoModels({});
        auto file=temp();
        auto doc=phrase::document({});
        phrase::Session session(phrase::compile(doc,48000,64));
        phrase::Monitor monitor;
        phrase::Transport capture(48000,true,&session);
        phrase::Bridge bridge(session,monitor,capture,doc,48000,64);
        auto request=[&](String line,bool ok=true){
            const auto r=JSON::parse(bridge.request(line));
            expect(bool(r["ok"])==ok,"Unexpected bridge response");
            return r;
        };
        const auto start=JSON::parse(R"({"op":"transport","action":"record"})");
        start.getDynamicObject()->setProperty("dryPath",file.getFile().getFullPathName());
        request(R"({"op":"apply","rig":{"version":1,"nodes":[],"output":"input"}})");
        request(JSON::toString(start,true),false);
        expect(!file.getFile().exists(),"Pending graph started a recording");
        session.render(std::span(raw).first(64));
        request(R"({"op":"monitor","inputGain":-60})");
        const auto first=request(JSON::toString(start,true))["transport"]["snapshot"];
        expect(first["events"].size()==0 && int(first["block"])==64 &&
               std::abs(double(first["inputGain"])+60)<1.e-5,"Initial snapshot");
        float level=monitor.inputGain;
        std::vector<float> reference;
        for (int i=0;i<50;++i) {
            if (i==1) {
                request(R"({"op":"preset","name":"lead"})");
                request(R"({"op":"preset","name":"clean"})");
                request(R"({"op":"monitor","inputGain":6})");
            }
            if (i==2) request(R"({"op":"set","id":"eq","param":"treble","value":-3})");
            if (i==17) request(R"({"op":"monitor","inputGain":-6})");
            if (i==25) request(R"({"op":"preset","name":"mono"})");
            const auto source=std::span(raw).subspan(i*64,64);
            const float before=level, target=monitor.inputGain;
            std::array<float,64> scaled;
            for (int j=0;j<64;++j) {
                level+=float(1./(.003*48000))*(target-level);
                scaled[j]=source[j]*level;
            }
            auto output=session.render(scaled);
            reference.insert(reference.end(),output.begin(),output.end());
            capture.render(source,output,gain,nullptr,0,0,target,before);
        }
        const auto plan=request(R"({"op":"transport","action":"finish"})")["transport"]["snapshot"];
        const auto edits=plan["events"];
        expect(edits.size()==4 && int(edits[0]["frame"])==64 &&
               edits[0]["patch"]["nodes"][2]["model"]=="clean-amp" &&
               int(edits[1]["frame"])==13*64 && int(edits[2]["frame"])==17*64 &&
               int(edits[3]["frame"])==25*64,"Wrong sample stamp or patch");
        expect(plan["modelHashes"]["cab-ir"].toString().length()==64,"Missing model hash");
        verify(file.getFile(),{raw.begin(),raw.begin()+reference.size()});
        std::istringstream input(std::string(reinterpret_cast<const char*>(raw.data()),reference.size()*sizeof(float)));
        std::ostringstream output;
        phrase::renderSnapshot(plan,48000,int(reference.size()),input,output);
        auto bytes=output.str();
        expect(bytes.size()==reference.size()*sizeof(float),"Wrong replay length");
        for (float& value:reference) {
            float copy;
            std::memcpy(&copy,bytes.data()+(&value-reference.data())*sizeof(float),sizeof(float));
            expect(std::abs(copy-value)<1.e-6f,"Replay differs from live output");
        }
    }
    auto render=[&](int count) {
        std::fill(mix.begin(),mix.end(),0.f);
        float* out[]{mix.data()};
        t.render(std::span(raw).first(count),std::span(fx).first(count),gain,out,1,0);
    };
    run("config",JSON::parse(R"({"click":true,"loopVolume":1,"beats":3,"bpm":120})"));
    layer("record");
    run("record",record);
    render(48000);
    expect(mix[1]!=0,"Click missing");
    auto end=run("finish");
    expect(double(end["position"])==1 && double(end["recordSeconds"])==1 &&
           int(end["beat"])==2 && end["peaks"].size()==100 && double(end["peaks"][0])==.5,"Clock or peaks");
    verify(dry.getFile(),raw);
    verify(wet.getFile(),fx);
    run("config",JSON::parse(R"({"click":false,"volume":0.5,"repeat":true})"));
    layer("play");
    layer("overdub");
    render(48000);
    expect(mix.front()==.5f,"Loop monitor");
    layer("play");
    render(128);
    expect(mix.front()==.75f,"Overdub missing");
    layer("undo");
    render(128);
    expect(mix.front()==.5f,"Undo failed");
    layer("stop");
    render(128);
    expect(mix.front()==.25f && layer("clear")["loopState"].toString()=="empty","Loop stop/clear");

    // A take shorter than graph latency must keep the original first
    // and last sample, even when the previous signal has not drained.
    for (const int count : {1,17,48,49,129}) {
        phrase::Rig graph(48000,256);
        graph.setOutput(graph.add(0,"peak-limiter"));
        phrase::Session session(std::move(graph));
        phrase::Transport capture(48000,true,&session);
        auto original=temp(),printed=temp();
        auto start=JSON::parse(R"({"action":"record"})");
        start.getDynamicObject()->setProperty("dryPath",original.getFile().getFullPathName());
        start.getDynamicObject()->setProperty("wetPath",printed.getFile().getFullPathName());
        session.render(std::span(fx).first(81));
        auto status=capture.request(start);
        expect(int(status["alignmentFrames"])==48 && !capture.allowsLatency(0) &&
               capture.allowsLatency(48),"Capture delay");
        std::vector<float> notes(count);
        notes.front()=.2f; notes.back()=-.25f;
        capture.render(notes,session.render(notes),gain,nullptr,0,0);
        auto result=capture.request(JSON::parse(R"({"action":"finish"})"));
        expect(std::abs(double(result["recordSeconds"])*48000-count)<1.e-7 &&
               capture.allowsLatency(0),"Tail changed the timeline");
        verify(original.getFile(),notes);
        verify(printed.getFile(),notes);
    }

    // One count-in bar, two measured bars. Neither boundary is aligned
    // with a block, and each duration must be rounded only once.
    auto counted=JSON::parse(R"({"command":"record","bars":2})");
    auto getState=[&]{ return t.request(JSON::parse(R"({"op":"meters"})")); };
    auto rejected=[&](String action,var m){
        try { run(action,m); }
        catch (const std::invalid_argument&) { return true; }
        return false;
    };
    run("config",JSON::parse(R"({"bpm":137})"));
    expect(int(run("loop",counted)["loopCountdown"])==3,"Missing count-in");
    render(24000);
    expect(mix[1]>.25f && int(getState()["loopCountdown"])==2,"Count-in click or counter");
    expect(layer("stop")["loopState"]=="empty","Cancel count-in");
    run("loop",counted);
    const int lead=int(std::round(48000.*60*3/137));
    const int n=int(std::round(48000.*60*6/137));
    render(48000);
    render(lead-48000-1);
    expect(getState()["loopState"]=="counting","Early capture");
    fx[0]=.125f;
    render(2);
    expect(getState()["loopState"]=="recording" &&
           double(getState()["loopSeconds"])==1./48000,"Late capture");
    expect(rejected("config",JSON::parse(R"({"beats":4})")),"Meter changed during capture");
    std::vector<float> expected(n,.25f);
    int remaining=n-1;
    for (;remaining>257;remaining-=257) {
        expected[n-remaining]=fx[0];
        render(257);
    }
    expected[n-remaining]=fx[0];
    render(remaining+1);
    expect(getState()["loopState"]=="playing" && mix[remaining]==.5f,"Late or early playback");
    fx[0]=.25f;
    auto saved=temp();
    auto loopFile=[&](String command){
        var m(new DynamicObject);
        m.getDynamicObject()->setProperty("path",saved.getFile().getFullPathName());
        m.getDynamicObject()->setProperty("command",command);
        return m;
    };
    auto info=run("loop",loopFile("save"));
    expect(int(info["loopBars"])==2 && double(info["loopBpm"])==137,"Wrong measured loop metadata");
    verify(saved.getFile(),expected);
    expect(rejected("loop",loopFile("save")),"Loop overwritten");
    layer("clear");
    expect(run("loop",loopFile("load"))["loopState"]=="stopped","Loaded loop unexpectedly playing");
    layer("play");
    render(2);
    expect(mix[0]==.5f && mix[1]==.375f,"Loop reload mismatch");
    auto stereo=temp();
    {
        auto stream=stereo.getFile().createOutputStream();
        std::unique_ptr<AudioFormatWriter> writer(
            WavAudioFormat().createWriterFor(stream.get(),44100,2,32,{},0));
        expect(writer!=nullptr,"Create stereo loop fixture");
        stream.release();
        std::vector<float> right(44100,.5f);
        const float* stereoSamples[]{fx.data(),right.data()};
        expect(writer->writeFromFloatArrays(stereoSamples,2,44100) && writer->flush(),
               "Write stereo loop fixture");
    }
    auto import=loopFile("load");
    import.getDynamicObject()->setProperty("path",stereo.getFile().getFullPathName());
    expect(double(run("loop",import)["loopSeconds"])==1,"Stereo loop duration");
    layer("play");
    render(48000);
    expect(std::abs(mix[24000]-.625f)<.001f,"Stereo loop sample rate and mono downmix");
    expect(double(run("loop",JSON::parse(R"({"command":"seek","seconds":0.75})"))["loopPosition"])==.75,"Loop seek");
    render(18000);
    expect(double(layer("stop")["loopPosition"])==.125,"Loop position after wrapping");
    render(480);
    expect(double(layer("play")["loopPosition"])==.125,"Loop resume position");
    expect(rejected("loop",JSON::parse(R"({"command":"seek","seconds":-1})")),"Negative loop seek");
    expect(rejected("loop",JSON::parse(R"({"command":"record","bars":1.5})")),"Fractional bars");
    run("config",JSON::parse(R"({"bpm":20})"));
    expect(rejected("loop",JSON::parse(R"({"command":"record","bars":32})")) &&
           getState()["loopState"]=="playing","Oversized loop changed playback");
    layer("clear");
    run("config",JSON::parse(R"({"bpm":120})"));

    var song(new DynamicObject);
    song.getDynamicObject()->setProperty("path",wet.getFile().getFullPathName());
    expect(double(run("load",song)["duration"])==1,"Backing duration");
    run("seek",JSON::parse(R"({"seconds":0.75})"));
    run("play");
    render(24000);
    expect(mix[0]>.25f && mix[0]<.252f && mix[143]==.375f && mix[23999]==.375f && double(run("pause")["position"])==.25,"Repeat or gain");
    auto a=temp(),b=temp();
    record.getDynamicObject()->setProperty("dryPath",a.getFile().getFullPathName());
    record.getDynamicObject()->setProperty("wetPath",b.getFile().getFullPathName());
    run("record",record);
    render(12000);
    expect(mix[0]>.373f && mix[0]<.375f && mix[143]==.25f,"Pause ramp");
    run("play");
    render(36000);
    end=run("finish");
    expect(double(end["recordStart"])==.25 && double(end["position"])==.25,"Shared timeline");
    verify(a.getFile(),raw);
    verify(b.getFile(),fx);
    run("config",JSON::parse(R"({"volume":1})"));
    render(256);
    expect(mix[0]>.375f && mix[0]<.377f && mix[143]==.5f,"Backing gain ramp");
    run("seek",JSON::parse(R"({"seconds":1})"));
    render(256);
    expect(mix[0]>.498f && mix[0]<.5f && mix[143]==.25f,"Seek fade-out");
    run("seek",JSON::parse(R"({"seconds":0.25})"));
    run("play");
    render(256);
    expect(mix[0]>.25f && mix[0]<.252f && mix[143]==.5f,"Play fade-in");
    // Four sources sum above unity. Trim the total once, before clipping.
    layer("record");
    render(128);
    layer("play");
    run("config",JSON::parse(R"({"click":true,"clickVolume":1,"volume":1})"));
    std::fill(gain.begin(),gain.end(),.001f);
    render(128);
    const double click=std::sin(MathConstants<double>::twoPi*1760/48000)*std::exp(-190./48000);
    expect(std::abs(mix[1]-(.75+click)*.001)<1e-8 && mix[6]>.001f && mix[6]<.002f,
           "Master gain must follow the full mix");
    std::fill(gain.begin(),gain.end(),1.f);
    expect(!bool(run("stop")["playing"]) && double(run("unload")["duration"])==0,"Stop or unload");

    phrase::Transport converted(44100,true);
    auto state=converted.request(song);
    expect(double(state["duration"])==1,"Converted duration");
    converted.request(JSON::parse(R"({"action":"play"})"));
    float* out[]{mix.data()};
    std::fill(mix.begin(),mix.end(),0.f);
    converted.render(raw,fx,gain,out,1,0);
    expect(std::abs(mix[22050]-.425f)<.001 && mix[44100]>.42f && mix[44250]==.25f,"Sample rate conversion");
#if JUCE_MAC || JUCE_LINUX
    // Restrict just this test process to force a real short disk write.
    auto c=temp(),d=temp();
    record.getDynamicObject()->setProperty("dryPath",c.getFile().getFullPathName());
    record.getDynamicObject()->setProperty("wetPath",d.getFile().getFullPathName());
    run("record",record);
    rlimit original{};
    expect(getrlimit(RLIMIT_FSIZE,&original)==0,"Read file limit");
    auto limited=original;
    limited.rlim_cur=1024;
    auto handler=std::signal(SIGXFSZ,SIG_IGN);
    expect(setrlimit(RLIMIT_FSIZE,&limited)==0,"Set file limit");
    render(48000);
    const auto meters=JSON::parse(R"({"op":"meters"})");
    auto failed=t.request(meters);
    for (int i=0;i<200 && !failed.hasProperty("recordError");++i) {
        std::this_thread::sleep_for(std::chrono::milliseconds(5));
        failed=t.request(meters);
    }
    render(48000);
    auto after=t.request(meters);
    String error;
    try { run("finish"); }
    catch (const std::runtime_error& e) { error=e.what(); }
    expect(setrlimit(RLIMIT_FSIZE,&original)==0,"Restore file limit");
    std::signal(SIGXFSZ,handler);
    expect(error.startsWith("Recording failed") && failed["recordError"].toString()==error &&
           bool(failed["recording"]) && after["position"]==failed["position"] &&
           after["recordSeconds"]==failed["recordSeconds"] &&
           !t.request(meters).hasProperty("recordError"),"Disk failure handling");
#endif
    // Also exercise the live command handoff with a separate render thread.
    phrase::Transport live(48000);
    std::atomic<bool> stop{};
    std::thread audio([&]{
        while (!stop) live.render(raw,fx,gain,nullptr,0,0);
    });
    const juce::ScopeGuard join{[&] { stop=true; audio.join(); }};
    live.request(JSON::parse(R"({"action":"loop","command":"record"})"));
    auto reading=live.request(JSON::parse(R"({"op":"meters"})"));
    expect(double(reading["loopSeconds"])>=1 && double(reading["frames"])>=48000,"Live handoff");
    return 0;
}
