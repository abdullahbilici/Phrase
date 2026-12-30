#include "transport.hpp"
#include "automation.hpp"
#include "engine/session.hpp"
#include <juce_audio_formats/juce_audio_formats.h>
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <thread>

namespace phrase {
namespace {
using namespace juce;
using namespace std::chrono_literals;
void check(bool valid, const char* message) {
    if (!valid) throw std::invalid_argument(message);
}

File path(const var& v) {
    check(v.isString() && File::isAbsolutePath(v.toString()),"Expected an absolute file path");
    return File(v.toString());
}

using Track = AudioBuffer<float>;
std::unique_ptr<Track> load(const File& file, double rate, int maximum=0) {
    WavAudioFormat wav;
    auto stream=file.createInputStream();
    check(stream!=nullptr,"Cannot open backing");
    std::unique_ptr<AudioFormatReader> reader(wav.createReaderFor(stream.release(),true));
    check(reader && reader->sampleRate>=8000 && reader->sampleRate<=384000 &&
          reader->numChannels>=1 && reader->numChannels<=2,"Expected mono or stereo WAV");
    const double ratio=reader->sampleRate/rate;
    const double frames=std::round(reader->lengthInSamples/ratio);
    check(frames>=1 && frames*reader->numChannels<=128*1024*1024,"Empty or oversized backing");
    check(!maximum || frames<=maximum,"Loop exceeds 120 seconds");
    AudioFormatReaderSource source(reader.get(),false);
    ResamplingAudioSource resampler(&source,false,int(reader->numChannels));
    resampler.setResamplingRatio(ratio);
    resampler.prepareToPlay(4096,rate);
    auto result=std::make_unique<Track>(int(reader->numChannels),int(frames));
    for (int i=0;i<int(frames);i+=4096)
        resampler.getNextAudioBlock({result.get(),i,std::min(4096,int(frames)-i)});
    return result;
}

struct MonoFile {
    std::unique_ptr<AudioFormatWriter> writer;
    FileOutputStream* output{};
    MonoFile(const File& file, double rate) {
        check(!file.exists(),"Recording file already exists");
        auto stream=file.createOutputStream();
        check(stream && stream->getPosition()==0,"Cannot create recording file");
        writer.reset(WavAudioFormat().createWriterFor(stream.get(),rate,1,32,{},0));
        check(writer!=nullptr,"Cannot create WAV writer");
        output=stream.release();
    }
    bool write(const float* samples, int n) {
        return writer->writeFromFloatArrays(&samples,1,n) && output->getStatus().wasOk();
    }
    bool finish() {
        bool ok=writer->flush();
        output->flush();
        return ok && output->getStatus().wasOk();
    }
};

// A single producer index publishes both channels together. Never skip a
// region on overflow: reject the take instead of silently shifting its time.
struct Take {
    static constexpr unsigned capacity=1u<<19;
    std::array<float,capacity> dry{};
    std::vector<float> wet;
    std::unique_ptr<Automation> automation;
    std::atomic<unsigned> head{},tail{};
    std::atomic<bool> done{},failed{};
    MonoFile left;
    std::unique_ptr<MonoFile> right;
    std::thread worker;
    Take(const File& a,const File& b,double rate,std::unique_ptr<Automation> plan)
        : wet(plan ? 0 : capacity),automation(std::move(plan)),left(a,rate),
          right(automation ? nullptr : std::make_unique<MonoFile>(b,rate)),worker([this]{ drain(); }) {}
    ~Take() { if (worker.joinable()) finish(); }
    bool finish() {
        done=true;
        worker.join();
        return !failed;
    }
    // Audio thread writes dry immediately, but only publishes a pair when
    // the corresponding wet sample has reached the output of the graph.
    unsigned received=0, skip=0;
    bool push(float a,float b,bool capture) noexcept {
        const unsigned h=head.load(std::memory_order_relaxed);
        if (failed.load(std::memory_order_relaxed)) return false;
        if (capture && received-tail.load(std::memory_order_acquire)>=capacity) {
            failed=true;
            return false;
        }
        if (capture) dry[received++%capacity]=a;
        if (skip) { --skip; return true; }
        if (right) wet[h%capacity]=b;
        head.store(h+1,std::memory_order_release);
        return true;
    }
    void drain() {
        unsigned t=0;
        while (!failed) {
            const bool ending=done.load();
            const unsigned pending=head.load(std::memory_order_acquire)-t;
            if (!pending && ending) break;
            if (!ending && pending<1024) {
                std::this_thread::sleep_for(2ms);
                continue;
            }
            const unsigned i=t%capacity,n=std::min({pending,capacity-i,8192u});
            if (!left.write(dry.data()+i,n) || (right && !right->write(wet.data()+i,n))) failed=true;
            t+=n;
            tail.store(t,std::memory_order_release);
        }
        if (!left.finish() || (right && !right->finish())) failed=true;
    }
};

constexpr auto recordFailure="Recording failed. Check disk speed and free space.";

enum Mode { empty, recording, playing, overdub, stopped, counting };
struct Settings {
    float volume=.7f,clickVolume=.3f,loopVolume=.7f;
    double bpm=120;
    int beats=4;
    bool click=false,repeat=false;
    void update(const var& m) {
        auto number=[&](Identifier key,double old,double lo,double hi) {
            if (!m.hasProperty(key)) return old;
            auto& v=m[key];
            check((v.isDouble() || v.isInt() || v.isInt64()) && double(v)>=lo && double(v)<=hi,
                  "Invalid transport value");
            return double(v);
        };
        auto flag=[&](Identifier key,bool old) {
            if (!m.hasProperty(key)) return old;
            check(m[key].isBool(),"Expected boolean");
            return bool(m[key]);
        };
        volume=number("volume",volume,0,1);
        loopVolume=number("loopVolume",loopVolume,0,1);
        clickVolume=number("clickVolume",clickVolume,0,1);
        bpm=number("bpm",bpm,20,400);
        auto count=number("beats",beats,1,32);
        check(count==int(count),"Expected whole beats");
        beats=int(count);
        click=flag("click",click);
        repeat=flag("repeat",repeat);
    }
};

struct State {
    Settings cfg;
    int64 frames{},position{},start{},written{},stride{};
    int duration{},beat{},length{},cursor{},bins{};
    Mode mode=empty;
    unsigned latency{},remaining{};
    std::size_t activeRevision{};
    int bars{},targetFrames{},leadFrames{};
    double loopBpm{};
    bool running{},taking{},recordError{},settled=true;
    std::array<float,1024> peaks{};
    void append(float level) noexcept {
        if (written%stride==0) {
            if (bins==int(peaks.size())) {
                bins/=2;
                for (int i=0;i<bins;++i) peaks[i]=std::max(peaks[2*i],peaks[2*i+1]);
                stride*=2;
            }
            peaks[bins++]=0;
        }
        peaks[bins-1]=std::max(peaks[bins-1],level);
        ++written;
    }
    var json(double rate) const {
        var result(new DynamicObject);
        auto set=[&](Identifier key,var value){ result.getDynamicObject()->setProperty(key,value); };
        set("frames",frames);
        set("position",position/rate);
        set("duration",duration/rate);
        set("playing",running);
        set("recording",taking);
        if (recordError) set("recordError",recordFailure);
        set("alignmentFrames",int(latency));
        set("recordStart",start/rate);
        set("recordSeconds",written/rate);
        set("repeat",cfg.repeat);
        set("volume",cfg.volume);
        set("click",cfg.click);
        set("clickVolume",cfg.clickVolume);
        set("bpm",cfg.bpm);
        set("beats",cfg.beats);
        set("beat",beat);
        set("loopVolume",cfg.loopVolume);
        constexpr const char* names[]={"empty","recording","playing","overdub","stopped","counting"};
        set("loopState",names[mode]);
        set("loopSeconds",length/rate);
        set("loopPosition",(mode==recording ? length : cursor)/rate);
        set("loopCountdown",mode==counting ? cfg.beats-beat : 0);
        set("loopBars",bars);
        set("loopBpm",loopBpm);
        Array<var> values;
        for (int i=0;i<bins;++i) values.add(peaks[i]);
        set("peaks",values);
        return result;
    }
};
}

struct Transport::Impl : State {
    const double rate;
    const bool offline;
    Session* session=nullptr;
    float targetGain=1, initialLevel=1;
    Levels levels;
    unsigned captureLatency{}; // control thread only
    double phase=0;
    LinearSmoothedValue<float> volume{cfg.volume},clickVolume{cfg.clickVolume},loopVolume{cfg.loopVolume};
    LinearSmoothedValue<float> transition{1.f};
    std::array<float,2> lastSong{},previousSong{};
    void crossfade() noexcept {
        previousSong=lastSong;
        transition.setCurrentAndTargetValue(0.f);
        transition.setTargetValue(1.f);
    }
    int tick=0;
    std::vector<float> loop,backup;
    bool canUndo=false;
    std::unique_ptr<Track> track;
    std::unique_ptr<Take> take;

    Impl(double hz,bool sync) : rate(hz),offline(sync),loop(size_t(hz*120)),backup(loop.size()) {
        for (auto* gain : {&volume,&clickVolume,&loopVolume,&transition}) gain->reset(rate,.003);
    }

    // Command storage belongs to the control thread until the callback
    // acknowledges it. Only bounded, noexcept operations run at block start.
    struct Command { virtual void apply() noexcept=0; };
    std::atomic<Command*> pending{};
    static_assert(std::atomic<Command*>::is_always_lock_free && std::atomic<unsigned>::is_always_lock_free);
    void failRecording() noexcept {
        // Retain the take until finish acknowledges the failure. The UI
        // still needs its Stop action to release the two output files.
        recordError=true;
    }
    void service() noexcept {
        settled=!session || session->latencySettled();
        if (session) activeRevision=session->activeRevision();
        if (taking && take->failed.load()) failRecording();
        if (auto* cmd=pending.exchange(nullptr)) cmd->apply();
    }
    template<class F> State send(F fn) {
        struct Task final : Command {
            Impl& engine;
            F& action;
            State snapshot;
            std::atomic<bool> ready{};
            Task(Impl& e,F& f):engine(e),action(f){}
            void apply() noexcept override {
                action();
                snapshot=engine;
                ready.store(true,std::memory_order_release);
            }
        } task(*this,fn);
        pending.store(&task);
        if (offline) service();
        const auto limit=std::chrono::steady_clock::now()+500ms;
        while (!task.ready.load(std::memory_order_acquire)) {
            if (std::chrono::steady_clock::now()>limit && pending.exchange(nullptr))
                throw std::runtime_error("Audio callback unavailable");
            std::this_thread::sleep_for(100us);
        }
        return task.snapshot;
    }

    State request(const var& msg,const var& patch,int block,var& snapshot) {
        auto state=send([]{});
        if (msg["op"]=="meters") return state;
        const auto action=msg["action"].toString();
        if (action=="config") {
            auto next=state.cfg;
            next.update(msg);
            if (state.mode==counting || (state.mode==recording && state.bars))
                check(next.bpm==state.cfg.bpm && next.beats==state.cfg.beats,
                      "Finish the measured loop before changing tempo or meter");
            return send([&]{
                if (next.click!=cfg.click && mode!=counting) phase=0,beat=0,tick=0;
                volume.setTargetValue(next.volume);
                loopVolume.setTargetValue(next.loopVolume);
                if (!cfg.click) clickVolume.setCurrentAndTargetValue(next.clickVolume);
                else clickVolume.setTargetValue(next.clickVolume);
                cfg=next;
                beat%=cfg.beats;
            });
        }
        if (action=="record") {
            check(!take,"Already recording");
            check(state.settled && (!session || state.activeRevision==session->submittedRevision()),
                  "Rig is switching. Start recording once the new rig is active.");
            const auto a=path(msg["dryPath"]);
            const bool paired=msg.hasProperty("wetPath");
            const auto b=paired ? path(msg["wetPath"]) : File{};
            check(!a.exists() && (!paired || (a!=b && !b.exists())),"Expected new recording files");
            auto plan=paired ? nullptr : std::make_unique<Automation>(patch,block,state.activeRevision);
            auto next=std::make_unique<Take>(a,b,rate,std::move(plan));
            auto recordingState=send([&]{
                take.swap(next);
                taking=true;
                latency=session ? unsigned(session->graph().latencySamples()) : 0;
                if (take->automation) take->automation->begin(targetGain,initialLevel);
                else take->skip=latency;
                remaining=0;
                recordError=false;
                written=bins=0;
                stride=int(rate/100);
                start=position;
            });
            captureLatency=recordingState.latency;
            if (take->automation) snapshot=take->automation->snapshot(false);
            return recordingState;
        }
        if (action=="finish") {
            check(take!=nullptr,"No active recording");
            std::unique_ptr<Take> completed;
            // End the requested interval exactly here. Only drain the
            // fixed graph delay, never append reverb or future dry input.
            state=send([&]{
                taking=false;
                if (!recordError && written && take->right) remaining=latency;
                if (!remaining) { take.swap(completed); recordError=false; }
            });
            if (!completed && offline) {
                const float zero=0;
                while (remaining) {
                    const float wet=session->render({&zero,1})[0];
                    if (!take->push(0,wet,false)) break;
                    --remaining;
                }
                remaining=0;
            }
            while (!completed) {
                send([&]{
                    if (!remaining || recordError) {
                        take.swap(completed);
                        remaining=0;
                        recordError=false;
                    }
                });
            }
            if (!completed->finish()) {
                throw std::runtime_error(recordFailure);
            }
            if (completed->automation) snapshot=completed->automation->snapshot(true);
            return state;
        }
        if (action=="loop") {
            const auto cmd=msg["command"].toString();
            auto measuredBars=[&]{
                if (!msg.hasProperty("bars")) return 0;
                const auto& v=msg["bars"];
                check((v.isInt() || v.isInt64() || v.isDouble()) && double(v)>=1 &&
                      double(v)<=32 && int(v)==double(v),"Expected 1 to 32 whole bars");
                return int(v);
            };
            if (cmd=="load") {
                check(state.mode==empty || state.mode==stopped || state.mode==playing,
                      "Finish the current layer first");
                const auto count=measuredBars();
                const auto& tempo=msg["loopBpm"];
                if (msg.hasProperty("loopBpm"))
                    check((tempo.isInt() || tempo.isInt64() || tempo.isDouble()) &&
                          double(tempo)>=20 && double(tempo)<=400,"Invalid loop tempo");
                const double bpm=double(tempo);
                auto audio=load(path(msg["path"]),rate,int(loop.size()));
                const int frames=audio->getNumSamples();
                // No allocation, decoding or file access on the audio thread.
                std::vector<float> ready(loop.size());
                for (int i=0;i<frames;++i) {
                    float sample=audio->getSample(0,i);
                    if (audio->getNumChannels()==2)
                        sample=.5f*sample+.5f*audio->getSample(1,i);
                    check(std::isfinite(sample),"Invalid loop sample");
                    ready[i]=sample;
                }
                return send([&]{
                    loop.swap(ready);
                    mode=stopped; length=frames; cursor=0; canUndo=false;
                    bars=count; loopBpm=bpm; targetFrames=leadFrames=0;
                });
            }
            if (cmd=="save") {
                // In both states the callback can only read the stable buffer.
                check(state.mode==stopped || state.mode==playing,"Finish the current loop first");
                MonoFile file(path(msg["path"]),rate);
                for (int i=0;i<state.length;i+=8192)
                    check(file.write(loop.data()+i,std::min(8192,state.length-i)),recordFailure);
                check(file.finish(),recordFailure);
                return state;
            }
            if (cmd=="clear" || cmd=="record" || (cmd=="stop" && state.mode==counting)) {
                const bool capture=cmd=="record";
                const int count=capture ? measuredBars() : 0;
                const double bar=rate*60*state.cfg.beats/state.cfg.bpm;
                const int frames=int(std::round(count*bar));
                check(frames<=int(loop.size()),"Loop exceeds 120 seconds");
                const int lead=count ? int(std::round(bar)) : 0;
                return send([&]{
                    mode=!capture ? empty : count ? counting : recording;
                    length=cursor=0; canUndo=false;
                    bars=count; loopBpm=count ? cfg.bpm : 0;
                    targetFrames=frames; leadFrames=lead;
                    if (count) phase=0,beat=0,tick=0;
                });
            }
            check(state.length>0,"Loop is empty");
            if (cmd=="seek") {
                const auto& v=msg["seconds"];
                check(state.mode==playing || state.mode==stopped,"Finish the current layer first");
                check((v.isDouble() || v.isInt64() || v.isInt()) && std::isfinite(double(v)) && double(v)>=0,
                      "Invalid loop position");
                const int frame=int(std::llround(std::min(double(v)*rate,double(state.length-1))));
                return send([&]{ cursor=frame; });
            }
            if (cmd=="play" || cmd=="stop") {
                const bool stop=cmd=="stop";
                return send([&]{
                    if (mode==recording) bars=targetFrames=0,loopBpm=0;
                    mode=stop?stopped:playing;
                    // Pause preserves the sample position for Resume.
                });
            }
            if (cmd=="overdub") {
                check(state.mode==playing || state.mode==stopped,"Finish the current layer first");
                // Playback is read-only. Snapshot the last layer off the audio thread.
                std::copy_n(loop.begin(),state.length,backup.begin());
                return send([&]{ mode=overdub; canUndo=true; });
            }
            check(cmd=="undo" && canUndo,"No layer to undo");
            return send([&]{
                loop.swap(backup);
                canUndo=false;
                if (mode==overdub) mode=playing;
            });
        }
        if (action=="pause") return send([&]{ crossfade(); running=false; });
        if (action=="play") {
            check(state.duration>0,"Load a backing first");
            check(!state.taking || state.position<state.duration,"Recording beyond backing");
            return send([&]{
                if (!running) crossfade();
                if (position>=duration && !taking) position=0;
                running=position<duration;
            });
        }
        check(!state.taking,"Finish recording before changing the timeline");
        if (action=="stop") return send([&]{ crossfade(); running=false; position=0; });
        if (action=="seek") {
            auto& v=msg["seconds"];
            check((v.isDouble() || v.isInt64() || v.isInt()) && std::isfinite(double(v)) && double(v)>=0,
                  "Invalid seek position");
            auto frame=std::llround(std::min(double(v)*rate,double(duration)));
            return send([&]{ crossfade(); position=frame; if (position==duration) running=false; });
        }
        check(action=="load" || action=="unload","Unknown transport action");
        auto next=action=="load"?load(path(msg["path"]),rate):nullptr;
        return send([&]{
            crossfade();
            track.swap(next);
            duration=track?track->getNumSamples():0;
            position=start=written=bins=0;
            running=false;
        });
    }

    float layer(float sample) noexcept {
        if (mode==recording) {
            loop[length++]=sample;
            if (length==(targetFrames ? targetFrames : int(loop.size()))) mode=playing;
            return 0;
        }
        if (mode!=playing && mode!=overdub) return 0;
        float previous=loop[cursor];
        if (mode==overdub) loop[cursor]+=sample;
        if (++cursor==length) cursor=0;
        return previous;
    }

    float clickSample() noexcept {
        if (!cfg.click && mode!=counting) return 0;
        const double time=tick++/rate;
        const float value=time<.035 ? float(std::sin(MathConstants<double>::twoPi*
            (beat==0?1760:1120)*time)*std::exp(-190*time)) : 0.f;
        phase+=cfg.bpm;
        if (phase>=60*rate) {
            phase-=60*rate;
            beat=(beat+1)%cfg.beats;
            tick=0;
        }
        if (mode==counting && --leadFrames==0) {
            mode=recording;
            phase=0; beat=tick=0;
        }
        return value;
    }
};

Transport::Transport(double rate,bool offline,Session* session):impl(std::make_unique<Impl>(rate,offline)){
    impl->session=session;
}
bool Transport::allowsLatency(std::size_t samples) const noexcept {
    return !impl->take || samples==impl->captureLatency;
}
Transport::Levels Transport::levels() const noexcept { return impl->levels; }
Transport::~Transport()=default;
juce::var Transport::request(const juce::var& msg,const juce::var& patch,int block,float gain) {
    if (impl->offline) impl->initialLevel=impl->targetGain=gain;
    juce::var snapshot;
    auto reply=impl->request(msg,patch,block,snapshot).json(impl->rate);
    if (snapshot.isObject()) reply.getDynamicObject()->setProperty("snapshot",snapshot);
    return reply;
}
void Transport::stagePatch(const juce::var& patch) {
    if (impl->take && impl->take->automation) impl->take->automation->stage(patch);
}

float Transport::render(std::span<const float> dry,std::span<const float> wet,
                       std::span<const float> gains,float* const* out,int channels,int offset,
                       float inputGain,float initialLevel) noexcept {
    auto& s=*impl;
    s.targetGain=inputGain;
    s.initialLevel=initialLevel;
    s.service();
    if (s.taking && s.take->automation &&
        !s.take->automation->observe(s.written,s.session ? s.session->activeRevision() : 0,inputGain))
        s.failRecording();
    s.levels={};
    float peak=0;
    for (int i=0;i<int(dry.size());++i) {
        float fx=std::isfinite(wet[i])?wet[i]:0;
        float raw=std::isfinite(dry[i])?dry[i]:0;
        if (s.taking && !s.recordError) {
            if (s.take->push(raw,fx,true)) s.append(std::abs(raw));
            else s.failRecording();
        }
        else if (s.remaining && !s.recordError) {
            if (!s.take->push(0,fx,false)) s.failRecording();
            --s.remaining;
        }
        const float guitarLoop=s.layer(fx)*s.loopVolume.getNextValue();
        const float extra=guitarLoop+s.clickSample()*s.clickVolume.getNextValue();
        const float fade=s.transition.getNextValue();
        const float volume=s.volume.getNextValue();
        float pre=0;
        for (int ch=0;ch<channels;++ch) {
            if (!out[ch]) continue;
            float backing=0;
            if (s.running) {
                auto& track=*s.track;
                float song=track.getSample(ch%track.getNumChannels(),int(s.position));
                if (channels==1 && track.getNumChannels()==2)
                    song=.5f*(song+track.getSample(1,int(s.position)));
                if (std::isfinite(song)) backing=song*volume;
            }
            const auto side=ch%2;
            s.lastSong[side]=std::lerp(s.previousSong[side],backing,fade);
            const float mix=fx+extra+s.lastSong[side];
            const float before=mix*gains[i];
            pre=std::max(pre,std::abs(before));
            const float level=std::clamp(before,-1.f,1.f);
            peak=std::max(peak,std::abs(level));
            out[ch][offset+i]=level;
        }
        s.levels.peak=std::max(pre,s.levels.peak);
        s.levels.clippedFrames+=pre>1.f;
        if (s.running || (s.taking && !s.recordError)) {
            ++s.position;
            if (s.duration && s.position>=s.duration) {
                if (s.running) s.crossfade();
                if (s.cfg.repeat) s.position%=s.duration;
                else s.running=false;
            }
        }
    }
    s.frames+=dry.size();
    return peak;
}
}
