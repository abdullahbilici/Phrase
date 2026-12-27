#pragma once
#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <numbers>
#include <vector>

namespace phrase {
// Input thread writes the final stereo mix. Only the output thread changes
// playback speed. The recording, transport and pitch clocks never move.
class OutputStream {
    using Pair = std::array<float,2>;
    static constexpr unsigned maxTaps=256, phases=1024, capacity=131072;
    static_assert(std::atomic<unsigned>::is_always_lock_free);
    std::vector<Pair> samples;
    std::vector<std::array<float,maxTaps>> kernel;
    const double ratio,outputHz;
    const unsigned taps,reserve;
    alignas(64) std::atomic<unsigned> head{};
    alignas(64) std::atomic<unsigned> tail{};
    bool active=false;
    double fraction=0, drift=0;
    float fade=0;
    Pair last{};

public:
    std::atomic<unsigned> drops{},starves{};
    OutputStream(double source,double dest,int inBlock,int outBlock)
      : samples(capacity),kernel(phases+1),ratio(source/dest),outputHz(dest),
        taps(ratio>1.4 ? maxTaps : 128),
        reserve(taps+inBlock+unsigned(std::ceil(outBlock*ratio))+unsigned(source*.002)) {
        // Blackman-windowed sinc, DC normalised at each fractional phase.
        // Scale the cutoff to the lower Nyquist including the drift margin.
        const double cutoff=.95*std::min(1.,1./(ratio*1.003));
        constexpr double pi=std::numbers::pi;
        for (unsigned p=0;p<=phases;++p) {
            double sum=0;
            for (unsigned k=0;k<taps;++k) {
                const double x=double(k)-(taps/2-1)-double(p)/phases;
                const double sinc=x==0 ? cutoff : std::sin(pi*x*cutoff)/(pi*x);
                const double a=2*pi*x/taps;
                kernel[p][k]=float(sinc*(.42+.5*std::cos(a)+.08*std::cos(2*a)));
                sum+=kernel[p][k];
            }
            for (float& value:kernel[p]) value=float(value/sum);
        }
    }
    void push(const float* left,const float* right,unsigned count) noexcept {
        auto h=head.load(std::memory_order_relaxed);
        if (count>capacity-(h-tail.load(std::memory_order_acquire))) {
            ++drops;
            return;
        }
        for (unsigned i=0;i<count;++i) samples[h++%capacity]={left[i],right[i]};
        head.store(h,std::memory_order_release);
    }
    void pull(float* const* out,int channels,int count) noexcept {
        auto t=tail.load(std::memory_order_relaxed);
        const auto h=head.load(std::memory_order_acquire);
        unsigned buffered=h-t;
        const unsigned target=std::max(reserve,taps+unsigned(std::ceil(count*ratio*1.003)));
        if (buffered>target*3) {
            // A stalled sink must not replay a long stale backlog.
            ++drops;
            t=h-target;
            buffered=target;
            active=false;
        }
        if (!active && buffered>=target) {
            active=true;
            fraction=drift=fade=0;
        }
        // Low pass the FIFO error so ordinary block jitter is not translated
        // into vibrato. Correct persistent hardware skew by at most 2500 ppm.
        const double error=(double(buffered)-target)/outputHz/ratio;
        drift+=(std::clamp(error*.95,-.0025,.0025)-drift)*std::min(1.,count/(.25*outputHz));
        const double step=ratio*(1+drift);
        for (int i=0;i<count;++i) {
            if (active && h-t<taps) {
                ++starves;
                active=false;
                t=h;
            }
            if (active) {
                const auto& weights=kernel[unsigned(fraction*phases+.5)];
                Pair frame{};
                for (unsigned k=0;k<taps;++k) {
                    const auto& s=samples[(t+k)%capacity];
                    for (unsigned ch=0;ch<2;++ch) frame[ch]+=s[ch]*weights[k];
                }
                last=frame;
                fade=std::min(1.f,fade+float(1/(outputHz*.002)));
                fraction+=step;
                t+=unsigned(fraction);
                fraction-=unsigned(fraction);
            } else fade=std::max(0.f,fade-float(1/(outputHz*.001)));
            for (int ch=0;ch<channels;++ch) if (out[ch]) {
                const float value=channels==1 ? .5f*(last[0]+last[1]) : last[ch%2];
                out[ch][i]=std::isfinite(value) ? std::clamp(value*fade,-1.f,1.f) : 0.f;
            }
        }
        tail.store(t,std::memory_order_release);
    }
};
}
