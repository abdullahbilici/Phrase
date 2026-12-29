#include "monitor.hpp"
#include <chrono>
#include <cmath>
#include <cstring>
#include <algorithm>
#include <stdexcept>

namespace phrase {
using namespace juce;

void Monitor::capture(const Rig& rig,std::span<const float> rawInput,float peak,double seconds,double rate,float pre,unsigned clippedFrames) noexcept {
    pitch.push(rawInput,frames,rate);
    // The input meter and calibration follow the rig's post-trim signal.
    dry = std::max(dry,rig.meter(Rig::input).peak);
    wet = std::max(wet,peak);
    prePeak=std::max(prePeak,pre);
    if (frames-lastClip>=2*rate) overload=0;
    if (clippedFrames) {
        lastClip=frames;
        clips+=clippedFrames;
        overload=std::max(overload,pre);
    }
    auto& snap = slots[writeSlot];
    if (!nextFrame) nextFrame=rate/60.;
    const auto count=std::min(snap.nodes.size(),rig.size());
    // A frame covers many small audio callbacks. Never join different nodes' samples.
    if (!accumulated || snap.count!=count) {
        snap.count=count;
        snap.waves=waves.load();
        for (std::size_t i=0;i<count;++i) snap.nodes[i].id[0]=0;
    }
    const auto width=snap.nodes.front().wave.size();
    const auto duration=accumulated+nextFrame-frames;
    const auto first=std::size_t(std::ceil(accumulated*width/duration));
    const auto end=std::min(width,std::size_t(std::ceil((accumulated+rawInput.size())*width/duration)));
    for (std::size_t i=0;i<count;++i) {
        auto& r=snap.nodes[i];
        const auto name=rig.id(i);
        if (name!=r.id) {
            const auto length=std::min(name.size(),sizeof(r.id)-1);
            std::memcpy(r.id,name.data(),length);
            r.id[length]=0;
            r.peak=0;
            r.dsp=0;
            if(snap.waves) r.wave.fill(0);
        }
        const auto meter=rig.meter(i);
        r.peak=std::max(r.peak,meter.peak);
        r.dsp+=meter.budgetPercent*rawInput.size();
        if (snap.waves) {
            auto src=rig.signal(i);
            for (auto k=first;k<end;++k) {
                auto pos=std::max(0.,k*duration/width-accumulated);
                r.wave[k]=src[std::min(src.size()-1,std::size_t(pos))];
            }
        }
    }
    accumulated+=rawInput.size();
    elapsed+=seconds;
    frames+=rawInput.size();
    if (frames < nextFrame) return;
    nextFrame+=rate/60.;
    for (std::size_t i=0;i<count;++i) snap.nodes[i].dsp/=accumulated;
    snap.dsp=100*elapsed*rate/accumulated;
    snap.frames=frames;
    snap.input=dry;
    snap.output=wet;
    snap.pre=prePeak;
    snap.overload=overload;
    snap.clips=clips;
    dry=wet=prePeak=0;
    elapsed=0;
    accumulated=0;
    writeSlot = middle.exchange(writeSlot | 4) & 3;
}

var Monitor::levels(double rate,int block) {
    if (middle.load() & 4) readSlot=middle.exchange(readSlot)&3;
    const auto& snap=slots[readSlot];
    Array<var> pitches;
    pitch.drain(snap.frames,rate,[&](const PitchReading& p) {
        auto* point=new DynamicObject();
        pitches.add(var(point));
        point->setProperty("frame",int64(p.frame));
        point->setProperty("hz",p.hz>0 ? var(p.hz) : var());
        point->setProperty("level",p.level);
        point->setProperty("confidence",p.confidence);
        point->setProperty("onset",p.onset);
        point->setProperty("uncertain",p.uncertain);
        Array<var> candidates;
        for (unsigned i=0;i<p.count;++i) {
            auto* c=new DynamicObject();
            candidates.add(var(c));
            c->setProperty("hz",p.candidates[i].hz);
            c->setProperty("confidence",p.candidates[i].confidence);
        }
        point->setProperty("candidates",candidates);
        hz=p.hz;
    });
    auto now=std::chrono::steady_clock::now();
    double dt=std::chrono::duration<double>(now-wall).count();
    if(dt>=.5) {
        auto ticks=std::clock();
        cpu=100.*(ticks-cpuTime)/CLOCKS_PER_SEC/dt;
        wall=now; cpuTime=ticks;
    }
    auto* o=new DynamicObject();
    var reply(o);
    o->setProperty("live",device!=nullptr);
    o->setProperty("rate",rate);
    o->setProperty("block",block);
    o->setProperty("frames",int64(snap.frames));
    o->setProperty("input",snap.input);
    o->setProperty("output",snap.output);
    o->setProperty("preClip",snap.pre);
    o->setProperty("clipPeak",snap.overload);
    o->setProperty("clippedFrames",int64(snap.clips));
    o->setProperty("hz",hz>0 ? var(hz) : var());
    o->setProperty("pitches",pitches);
    o->setProperty("dsp",snap.dsp);
    o->setProperty("cpu",cpu);
    const auto external=sink && sink!=device;
    const unsigned drops=stream ? stream->drops.load() : 0;
    const unsigned starvation=stream ? stream->starves.load() : 0;
    o->setProperty("outputRate",sink ? sink->getCurrentSampleRate() : 0.);
    o->setProperty("outputBlock",sink ? sink->getCurrentBufferSizeSamples() : 0);
    o->setProperty("outputOverruns",int64(drops));
    o->setProperty("outputUnderruns",int64(starvation));
    o->setProperty("xruns",int64(drops)+starvation+
        (device ? std::max(0,device->getXRunCount()) : 0)+
        (external ? std::max(0,sink->getXRunCount()) : 0));
    Array<var> nodes;
    for(std::size_t i=0;i<snap.count;++i){
        const auto& r=snap.nodes[i];
        auto* node=new DynamicObject();
        nodes.add(var(node));
        node->setProperty("id",String::fromUTF8(r.id));
        node->setProperty("peak",r.peak);
        node->setProperty("dsp",r.dsp);
        Array<var> values;
        if (snap.waves && waves.load()) for (float v:r.wave) values.add(std::round(v*100000.)/100000.);
        node->setProperty("wave",values);
    }
    o->setProperty("nodes",nodes);
    return reply;
}

void Monitor::configure(const var& msg) {
    auto gain=[&](const Identifier& key, float ceiling,float initial){
        if (!msg.hasProperty(key)) return initial;
        auto v=msg[key];
        if (!(v.isDouble()||v.isInt()||v.isInt64()) || !(float(v)>=-60 && float(v)<=ceiling))
            throw std::invalid_argument("Gain outside range");
        return Decibels::decibelsToGain(float(v));
    };
    float input=gain("inputGain",12,inputGain.load()), output=gain("outputGain",0,outputGain.load());
    if (msg.hasProperty("waves") && !msg["waves"].isBool()) throw std::invalid_argument("Invalid waves flag");
    inputGain=input; outputGain=output;
    if (msg.hasProperty("waves")) waves=bool(msg["waves"]);
    configured=true;
}

var deviceList() {
    AudioDeviceManager manager;
    Array<var> devices;
    for (auto* type:manager.getAvailableDeviceTypes()) {
        type->scanForDevices();
        const auto ins=type->getDeviceNames(true),outs=type->getDeviceNames(false);
        auto names=ins;
        names.addArray(outs);
        names.removeDuplicates(false);
        for (auto name:names) {
            std::unique_ptr<AudioIODevice> input(ins.contains(name)?type->createDevice({},name):nullptr);
            std::unique_ptr<AudioIODevice> output(outs.contains(name)?type->createDevice(name,{}):nullptr);
            if (!input && !output) continue;
            auto* info=new DynamicObject();
            devices.add(var(info));
            info->setProperty("name",name);
            info->setProperty("separate",input && output && separateClocks(*type,name,*input));
            info->setProperty("inputs",input ? input->getInputChannelNames().size() : 0);
            info->setProperty("outputs",output ? output->getOutputChannelNames().size() : 0);
            for (bool isInput:{true,false}) {
                auto* d=isInput ? input.get() : output.get();
                Array<var> rates,blocks;
                if (d) {
                    for(double v:d->getAvailableSampleRates()) if(v>=44100 && v<=96000) rates.add(v);
                    for(int v:d->getAvailableBufferSizes()) if(!isInput || v==64||v==128||v==256||v==512) blocks.add(v);
                }
                info->setProperty(isInput?"inputRates":"outputRates",rates);
                info->setProperty(isInput?"inputBlocks":"outputBlocks",blocks);
                if (isInput==bool(input)) {
                    info->setProperty("rates",rates);
                    info->setProperty("blocks",blocks);
                }
            }
        }
    }
    return devices;
}
}
