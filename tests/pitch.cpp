#include "../live/pitch.hpp"
#include <iostream>
#include <numbers>
#include <random>
#include <stdexcept>
#include <thread>
#include <vector>

using phrase::PitchReading;

static void check(bool pass,const char* message) {
    if (!pass) throw std::runtime_error(message);
}

static double bend(double t) {
    return std::max(0.,200-std::abs(t-.32)*200/.12);
}

static double vibrato(double t) {
    return 12*std::sin(2*std::numbers::pi*5*t);
}

static std::vector<PitchReading> play(int rate,int block,bool poll) {
    phrase::PitchHistory history;
    std::vector<float> audio(2*rate);
    double phase=0;
    std::mt19937 noise(1);
    for (int i=0;i<2*rate;++i) {
        double t=double(i)/rate;
        double cents=t<.5 ? bend(t) : t<1.5 ? vibrato(t) : 500;
        phase+=2*std::numbers::pi*220*std::exp2(cents/1200)/rate;
        double amp=t<.1 || t>=1.8 ? 0 : t<1.65 ? .08 : .22;
        audio[i]=float(amp*(std::sin(phase)+.35*std::sin(2*phase)+.2*std::sin(3*phase)));
        if (t>=1.9) audio[i]=.05f*(float(noise())/float(noise.max())-.5f);
    }
    std::vector<PitchReading> out;
    auto emit=[&](PitchReading p){out.push_back(p);};
    for (int i=0;i<2*rate;i+=block) {
        int n=std::min(block,2*rate-i);
        history.push(std::span(audio).subspan(i,n),i,rate);
        if (poll) history.drain(i+n,rate,emit);
    }
    history.drain(audio.size(),rate,emit);
    history.drain(audio.size(),rate,emit);
    return out;
}

static void exercise(int rate) {
    auto delayed=play(rate,127,false), frequent=play(rate,512,true);
    check(delayed.size()==199 && frequent.size()==199,"Missing or repeated hops");
    double peak=0, width=0;
    int attacks=0;
    for (unsigned i=0;i<delayed.size();++i) {
        auto p=delayed[i], q=frequent[i];
        check(p.frame==q.frame && p.hz==q.hz && p.level==q.level &&
              p.confidence==q.confidence && p.onset==q.onset,"Polling affected output");
        check(p.count==q.count && p.uncertain==q.uncertain,"Polling changed classification");
        for (unsigned k=0;k<p.count;++k)
            check(p.candidates[k].hz==q.candidates[k].hz &&
                  p.candidates[k].confidence==q.candidates[k].confidence,"Polling changed evidence");
        double t=double(p.frame)/rate;
        check(std::abs(t-(i+.5)/100)<=1.01/rate,"Timestamp drift");
        if (p.onset && t<1.9) {
            check(std::abs(t-.1)<.011 || std::abs(t-1.65)<.011,"Spurious attack");
            ++attacks;
        }
        if (t<.09 || (t>1.81 && t<1.89))
            check(!p.hz && !p.level && !p.onset && !p.confidence,"Silence");
        if (t>1.92) check(!p.count && p.uncertain && !p.hz && !p.confidence && p.level>.005,"Noise");
        if (t<.13 || t>1.77 || std::abs(t-1.5)<.02 || std::abs(t-1.65)<.02) continue;
        check(p.hz>0 && p.confidence>.85 && p.confidence<=1,"Unvoiced tone");
        check(!p.uncertain && p.count==1 && p.candidates[0].hz==p.hz,"Mono candidate");
        double cents=1200*std::log2(p.hz/220);
        if (t<.5) {
            check(std::abs(cents-bend(t))<10,"Fast bend");
            peak=std::max(peak,cents);
        } else if (t<1.5) {
            check(std::abs(cents-vibrato(t))<3,"Vibrato");
            width=std::max(width,cents);
        } else check(std::abs(cents-500)<5,"Legato");
    }
    check(attacks==2 && peak>=185 && width>11,"Lost attack or motion");
}

// Single-string modal synthesis. Pluck position sets the harmonic mix,
// higher modes decay faster, and each strike adds a short pick transient.
static void stringTest(int rate,double hz,double gain,bool weak) {
    phrase::PitchHistory history;
    std::vector<float> audio(rate);
    std::mt19937 noise(42);
    constexpr double first=.083, again=.563, stop=.9;
    double phase=0;
    for (int i=0;i<rate;++i) {
        const double t=double(i)/rate;
        if (t<first || t>=stop) continue;
        const double age=t-(t<again ? first : again);
        phase+=2*std::numbers::pi*hz*std::exp2(bend(t)/1200)/rate;
        double sample=.24*std::exp(-age*700)*(2.*noise()/noise.max()-1);
        for (int k=1;k<=12;++k) {
            const double mode=std::sin(k*.54)/k;
            const double weight=weak && k%2 ? .12 : 1.;
            sample+=weight*mode*std::exp(-age*(1.6+.12*k*k))*std::sin(k*phase);
        }
        audio[i]=float(gain*sample);
    }
    history.push(audio,0,rate);
    int attacks=0;
    double peak=0;
    history.drain(audio.size(),rate,[&](PitchReading p){
        const double t=double(p.frame)/rate;
        if (p.onset) {
            check(std::abs(t-(attacks==0 ? first : again))<.02,"Misplaced string attack");
            ++attacks;
        }
        if (t<first-.01 || t>stop+.01)
            check(!p.hz && !p.level && !p.onset,"Muted string");
        if (t<first+.03 || t>stop-.03 || std::abs(t-again)<.03) return;
        check(p.hz>0 && p.confidence>.85,"Lost ringing string");
        const double cents=1200*std::log2(p.hz/hz);
        check(std::abs(cents-bend(t))<15,"String pitch error");
        peak=std::max(peak,cents);
    });
    check(attacks==2 && peak>=185,"Lost string attack or bend peak");
}

// A 2:3 pair has a common period at 110 Hz. Its two physical tones
// should survive until mute without sending that false low note to Practice.
static void simultaneous(int rate,bool triple) {
    phrase::PitchHistory history;
    const double notes[]={220,330,415.3};
    unsigned voices=triple ? 3 : 2;
    std::vector<float> samples(rate/2);
    for (int i=0;i<rate*4/10;++i) {
        for (unsigned k=0;k<voices;++k) {
            const double phase=2*std::numbers::pi*notes[k]*i/rate;
            samples[i]+=float(.08*(std::sin(phase)+(triple ? .3*std::sin(2*phase) : 0)));
        }
    }
    history.push(samples,0,rate);
    int confirmed=0;
    history.drain(samples.size(),rate,[&](PitchReading p){
        const double t=double(p.frame)/rate;
        if (t>.42) check(!p.count && !p.uncertain && !p.hz,"Stale chord");
        if (t<.07 || t>.37) return;
        check(!p.hz && !p.confidence && !p.uncertain && p.count==voices,"Wrong voice count");
        for (unsigned k=0;k<voices;++k) {
            const auto c=p.candidates[k];
            check(std::abs(1200*std::log2(c.hz/notes[k]))<12 && c.confidence>.65 && c.confidence<=1,
                  "Unexpected partial");
        }
        ++confirmed;
    });
    check(confirmed>=29,"Missing chord frames");
}

static void rejectAlias(int rate) {
    // A box-average decimator alone leaves a strong alias near 220 Hz.
    const double f=double(rate)/int(rate/12000)-220;
    phrase::PitchHistory history;
    std::vector<float> samples(rate/5);
    for (unsigned i=0;i<samples.size();++i)
        samples[i]=float(.25*std::sin(2*std::numbers::pi*f*i/rate));
    history.push(samples,0,rate);
    history.drain(samples.size(),rate,[](PitchReading p){
        check(!p.count && !p.hz,"Folded high tone");
    });
}

static void quietInput() {
    phrase::PitchHistory history;
    std::array<float,4800> audio{};
    for (unsigned i=0;i<audio.size();++i)
        audio[i]=float(.0008*std::sin(2*std::numbers::pi*i*110/48000));
    history.push(audio,0,48000);
    int count=0;
    history.drain(audio.size(),48000,[&](PitchReading p){
        ++count;
        check(p.level>0 && p.level<.001 && !p.hz && !p.confidence && !p.onset,
              "Below-threshold input");
    });
    check(count==9,"Missing quiet intervals");
}

static void overrun() {
    phrase::PitchHistory history;
    std::array<float,480> silence{};
    for (int i=0;i<1300;++i) history.push(silence,i*480,48000);
    int count=0;
    history.drain(1300*480,48000,[&](PitchReading p){
        check(p.frame==(276+count)*480u+240,"Ring order");
        ++count;
    });
    check(count==1023,"Ring retention");
}

static void concurrentDrain() {
    phrase::PitchHistory history;
    std::atomic<unsigned> through{};
    constexpr unsigned hops=5000;
    std::thread producer([&]{
        std::array<float,480> input{};
        for (unsigned i=0;i<hops;++i) {
            input.fill(float(i+1)*1e-7f);
            history.push(input,i*480,48000);
            through.store((i+1)*480);
        }
    });
    unsigned last=0;
    auto verify=[&](PitchReading p) {
        check(p.frame>last && p.frame%480==240,"Out-of-order observation");
        check(std::abs(p.level-(p.frame/480+1)*1e-7)<1e-9,"Torn observation");
        last=unsigned(p.frame);
    };
    while (through.load()<hops*480) history.drain(through.load(),48000,verify);
    producer.join();
    history.drain(through.load(),48000,verify);
    check(last==(hops-2)*480+240,"Missing tail");
}

int main() {
    for (int rate : {44100,48000,88200,96000,47999}) {
        exercise(rate);
        simultaneous(rate,false);
        simultaneous(rate,true);
        rejectAlias(rate);
        for (double hz:{82.41,110.,440.,1318.51}) {
            phrase::PitchHistory history;
            std::vector<float> tone(rate/5);
            for (unsigned i=0;i<tone.size();++i)
                tone[i]=float(.2*std::sin(2*std::numbers::pi*i*hz/rate));
            history.push(tone,0,rate);
            history.drain(tone.size(),rate,[&](PitchReading p){
                if (p.frame>rate*.03)
                    check(p.hz>0 && std::abs(1200*std::log2(p.hz/hz))<5,"Steady pitch");
            });
        }
    }
    for (int rate : {44100,48000,88200,96000})
        for (double hz : {82.41,110.,440.,659.25,987.77,1174.66})
            for (double gain : {.012,.08,.4})
                for (bool weak : {false,true}) stringTest(rate,hz,gain,weak);
    quietInput();
    overrun();
    concurrentDrain();
    std::cout<<"Pitch tests passed\n";
}
