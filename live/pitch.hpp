#pragma once

#include "pitch_spectrum.hpp"
#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <memory>
#include <span>

namespace phrase {

class PitchHistory {
    // One fixed sample rate per live session (44.1–96 kHz).
    struct Hop {
        std::array<float,960> samples{};
        int size{};
        std::uint64_t end{}, sequence{};
    };
    // Each thread owns one extra buffer. Exchanging indices transfers
    // ownership without waiting, even when overwriting unread audio.
    static constexpr unsigned capacity=1024;
    std::unique_ptr<Hop[]> buffers{new Hop[capacity+2]};
    std::array<std::atomic<unsigned>,capacity> ring{};
    unsigned writer=capacity, reader=capacity+1;
    static_assert(std::atomic<unsigned>::is_always_lock_free);
    std::atomic<std::uint64_t> published{};
    static_assert(std::atomic<std::uint64_t>::is_always_lock_free);
    bool waiting{};
    std::uint64_t written{}, read{};
    double nextEnd{};

    // Consumer only. Keep one hop of lookahead to align energy and attack
    // with the centre of the pitch estimate, independently of UI timing.
    Hop left, centre;
    pitch::Evidence evidence;
    double previousLevel{}, previousEdge{};
    int refractory{};

    static void estimate(PitchReading& result,const Hop& a,const Hop& b,const Hop& c,double rate) {
        // Low-pass with a triangular kernel before reducing to ~12 kHz.
        const int stride=int(rate/12000);
        const double sr=rate/stride;
        std::array<float,512> x;
        int count=0, phase=0;
        double sum=0, filtered=0;
        std::array<float,8> delay{};
        for (auto hop : {&a,&b,&c}) {
            for (int i=0;i<hop->size;++i) {
                const float v=hop->samples[i];
                sum+=double(v)-delay[phase];
                delay[phase]=v;
                filtered+=sum;
                if (++phase==stride) {
                    x[count++]=float(filtered/(stride*stride));
                    phase=0;
                    filtered=0;
                }
            }
        }
        // YIN cumulative mean normalized difference. Centre each pair of
        // windows at the same instant so bends don't skew with the lag.
        const int limit=int(sr/60)+1, width=count-limit;
        double total=0, before=1, last=1, d0=0, d1=0;
        for (int lag=1;lag<=limit;++lag) {
            const int start=(limit-lag)/2;
            double d=0;
            for (int i=start;i<start+width;++i) {
                const double delta=double(x[i])-x[i+lag];
                d+=delta*delta;
            }
            total+=d;
            const double score=total>0 ? d*lag/total : 1;
            if (lag-1>=int(sr/1400) && last<.35 && last<before && last<=score) {
                // Interpolate the raw minimum to avoid normalization bias.
                const double curvature=d0-2*d1+d;
                const double offset=curvature>0 ? std::clamp(.5*(d0-d)/curvature,-.5,.5) : 0;
                double period=lag-1+offset;
                // Validate the trough at the original sample rate. Rounding
                // short periods after decimation can hide a strong match.
                // A weak fundamental can also yield an early half-period
                // match, so compare it with twice the candidate period.
                auto residual=[&](double shift) {
                    shift*=stride;
                    const int n=int(shift);
                    const int start=(a.size+b.size+c.size-n-1-width*stride)/2;
                    auto sample=[&](int j) {
                        if (j<a.size) return a.samples[j];
                        j-=a.size;
                        return j<b.size ? b.samples[j] : c.samples[j-b.size];
                    };
                    double error=0, power=0;
                    for (int i=0;i<width;++i) {
                        const int j=start+i*stride;
                        const double u=sample(j), w=sample(j+n);
                        const double v=w+(shift-n)*(sample(j+n+1)-w);
                        error+=(u-v)*(u-v);
                        power+=u*u+v*v;
                    }
                    return power>0 ? error/power : 1.;
                };
                double error=residual(period);
                if (2*period<=limit && error>.015) {
                    const double longer=residual(2*period);
                    if (longer<.35*error) {
                        period*=2;
                        error=longer;
                    }
                }
                if (error<.15) {
                    result.hz=sr/period;
                    result.confidence=1-error;
                    return;
                }
            }
            before=last;
            last=score;
            d0=d1;
            d1=d;
        }
    }

    PitchReading measure(const Hop& right,double rate) {
        PitchReading result;
        result.frame=centre.end-centre.size/2;
        double power=0, edgePower=0;
        double prior=left.size ? left.samples[left.size-1] : centre.samples[0];
        for (int i=0;i<centre.size;++i) {
            const double v=centre.samples[i];
            power+=v*v;
            edgePower+=(v-prior)*(v-prior);
            prior=v;
        }
        result.level=std::sqrt(power/centre.size);
        const double edge=std::sqrt(edgePower/centre.size);
        // Require a level jump or a burst of bright pick noise. A smooth
        // change in frequency alone should not retrigger a sustained note.
        if (refractory) --refractory;
        if (result.level>=.001) {
            result.onset=!refractory && (result.level>1.8*previousLevel ||
                (edge>3*previousEdge && edge>.08*result.level && result.level>1.1*previousLevel));
            if (result.onset) refractory=4;
            if (left.size) {
                estimate(result,left,centre,right,rate);
                evidence.resolve(result,rate);
            } else result.uncertain=true;
        } else evidence.forget();
        previousLevel=result.level;
        previousEdge=edge;
        return result;
    }

public:
    PitchHistory() {
        for (unsigned i=0;i<capacity;++i) ring[i]=i;
    }

    // Audio thread. Never wait for a reader, even on ring overrun.
    void push(std::span<const float> input,std::uint64_t frame,double rate) noexcept {
        if (rate<44100 || rate>96000 || !std::isfinite(rate)) return;
        if (!nextEnd) nextEnd=frame+rate/100;
        for (float v:input) {
            auto& pending=buffers[writer];
            pending.samples[pending.size++]=std::isfinite(v) ? v : 0;
            if (++frame<std::uint64_t(nextEnd+.5) && pending.size<960) continue;
            pending.end=frame;
            pending.sequence=written;
            writer=ring[written%capacity].exchange(writer,std::memory_order_acq_rel);
            published.store(++written,std::memory_order_release);
            buffers[writer].size=0;
            nextEnd+=rate/100;
        }
    }

    // Single control thread. Consume each completed interval at most once.
    template<class Emit>
    void drain(std::uint64_t through,double rate,Emit emit) {
        const auto end=published.load(std::memory_order_acquire);
        while (waiting || read<end) {
            if (!waiting) {
                if (end-read>capacity) read=end-capacity;
                reader=ring[read%capacity].exchange(reader,std::memory_order_acq_rel);
                // The producer may have lapped us since the published load.
                read=buffers[reader].sequence+1;
                waiting=true;
            }
            const auto& hop=buffers[reader];
            if (hop.end>through) break;
            waiting=false;
            if (centre.end!=hop.end-hop.size) {
                left.size=centre.size=0;
                previousLevel=previousEdge=0;
                refractory=0;
                evidence.clear();
            }
            evidence.append({hop.samples.data(),std::size_t(hop.size)});
            if (centre.size) emit(measure(hop,rate));
            left=centre;
            centre=hop;
        }
    }
};
}
