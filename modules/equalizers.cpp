#include "engine/module.hpp"
#include "level.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <numbers>

namespace phrase {
namespace {
// Trapezoidal state-variable bell. Q follows the Audio EQ Cookbook
// convention, so a cut exactly cancels the same boost at equal Q.
// Integrator states remain meaningful as the host sweeps frequency.
struct Bell {
    double s1{}, s2{}, g{}, k{}, band{};
    double nextG{}, nextK{}, nextBand{};
    void tune(double rate, double hz, double q, double db) noexcept {
        const double a = std::pow(10., db / 40.);
        nextG = std::tan(std::numbers::pi * std::min(hz/rate, .45));
        nextK = 1. / (q*a);
        nextBand = a*a-1.;
        if (g==0) { g=nextG; k=nextK; band=nextBand; }
    }
    double tick(double x, double slew) noexcept {
        g += slew*(nextG-g);
        k += slew*(nextK-k);
        band += slew*(nextBand-band);
        // Store normalized band-pass state. A sudden Q decrease must
        // not multiply energy accumulated with the narrower bandwidth.
        const double v1 = (s1 + g*(k*x-s2))/(1.+g*(g+k));
        const double v2 = s2 + g*v1;
        s1 = 2.*v1 - s1;
        s2 = 2.*v2 - s2;
        return x + band*v1;
    }
};

constexpr std::array<double,7> centres{100,200,400,800,1600,3200,6400};
template<bool Graphic>
class Equalizer final : public Processor {
    double rate{}, trim{}, slew{};
    std::array<Bell,Graphic ? centres.size() : 2> bells{};
    double headroom() const noexcept {
        // Split the prewarped axis at the geometric mean. On each
        // half, the more distant bell cannot exceed its midpoint gain.
        // Bound the combined boost to +18 dB without clipping the audio.
        const auto& a=bells[0];
        const auto& b=bells[1];
        const double delta=a.g-b.g;
        const double distance=delta*delta/(a.g*b.g);
        auto peak=[](const Bell& f) {
            const double v=1.+std::max(0.,f.band);
            return v*v;
        };
        auto midpoint=[&](const Bell& f) {
            return 1.+(peak(f)-1.)*(f.k*f.k)/(f.k*f.k+distance);
        };
        const double bound=std::max(peak(a)*midpoint(b),peak(b)*midpoint(a));
        return std::min(trim,7.943282347242816/std::sqrt(bound));
    }
public:
    void prepare(double sr, std::size_t) override {
        rate=sr;
        slew=-std::expm1(-1./(.006*rate));
        reset();
    }
    void reset() noexcept override { bells={}; trim=0; }
    void process(std::span<float> audio, std::span<const float> p) noexcept override {
        for (std::size_t i=0; i<bells.size(); ++i) {
            if constexpr (Graphic) bells[i].tune(rate,centres[i],std::numbers::sqrt2,p[i]);
            else bells[i].tune(rate,p[3*i],p[3*i+1],p[3*i+2]);
        }
        const double requested = std::pow(10., p.back()/20.);
        if (trim==0) trim=requested;
        for (auto& x : audio) {
            trim += slew*(requested-trim);
            double y=x;
            for (auto& bell:bells) y=bell.tick(y,slew);
            x=float(y*(Graphic ? trim : headroom()));
        }
        for (auto& bell:bells) {
            if (std::abs(bell.s1)<1e-28) bell.s1=0;
            if (std::abs(bell.s2)<1e-28) bell.s2=0;
            if (std::abs(bell.band)<1e-28) bell.band=0;
        }
    }
};

// Sample-peak ceiling, not an oversampled true-peak meter. Hold a new gain
// minimum until the delayed transient exits. An N-sample box average reaches
// that gain before the peak. All state updates, including bypass reset, are O(1).
class PeakLimiter final : public Processor {
    struct Frame { float audio; double gain; };
    std::vector<Frame> line;
    std::size_t cursor{}, filled{}, hold{};
    double rate{}, gain{}, sum{};
public:
    void prepare(double sr, std::size_t) override {
        rate=sr;
        line.resize(std::max(1L,std::lround(sr*.001)));
        reset();
    }
    bool trackDuringBypass() const noexcept override { return true; }
    std::size_t latencySamples() const noexcept override { return line.size(); }
    void reset() noexcept override {
        cursor=filled=hold=0;
        sum=static_cast<double>(line.size());
        gain=1;
    }
    void process(std::span<float> audio, std::span<const float> p) noexcept override {
        const float boost=gainFromDb(p[0]), ceiling=gainFromDb(p[1]);
        const double release=-std::expm1(-1000./(p[2]*rate));
        for(auto& sample : audio) {
            const float x=sample*boost;
            const double target=std::abs(x)>ceiling ? double(ceiling)/std::abs(x) : 1.;
            if (target<=gain) { gain=target; hold=line.size(); }
            else if (hold) --hold;
            else gain=std::min(target,gain+release*(1.-gain));
            auto& frame=line[cursor];
            const bool ready=filled==line.size();
            const float delayed=ready ? frame.audio : 0.f;
            sum+=gain-(ready ? frame.gain : 1.);
            frame={x,gain};
            if(!ready) ++filled;
            if(++cursor==line.size()) cursor=0;
            // A live ceiling edit also applies to peaks already in flight.
            sample=std::clamp(float(delayed*(sum/line.size())),-ceiling,ceiling);
        }
    }
};
}

void addEqualizers(Catalog& models) {
    models.push_back({"parametric-eq","Parametric EQ","eq",{
        {"freq1","Frequency 1","Hz",40,4000,350},
        {"q1","Q 1","",.3f,12,1},
        {"gain1","Gain 1","dB",-18,18,0},
        {"freq2","Frequency 2","Hz",200,12000,2200},
        {"q2","Q 2","",.3f,12,1},
        {"gain2","Gain 2","dB",-18,18,0},
        {"level","Level","dB",-24,6,0}
    },[]{ return std::make_unique<Equalizer<false>>(); }});
    models.push_back({"graphic-eq","Graphic EQ","eq",{
        {"hz100","100 Hz","dB",-12,12,0},
        {"hz200","200 Hz","dB",-12,12,0},
        {"hz400","400 Hz","dB",-12,12,0},
        {"hz800","800 Hz","dB",-12,12,0},
        {"hz1600","1.6 kHz","dB",-12,12,0},
        {"hz3200","3.2 kHz","dB",-12,12,0},
        {"hz6400","6.4 kHz","dB",-12,12,0},
        {"level","Level","dB",-24,6,0}
    },[]{ return std::make_unique<Equalizer<true>>(); }});
    models.push_back({"peak-limiter","Peak Limiter","dynamics",{
        {"input","Input","dB",-12,24,0},
        {"ceiling","Ceiling","dBFS",-24,0,-1},
        {"release","Release","ms",10,1000,100}
    },[]{ return std::make_unique<PeakLimiter>(); }});
}
}
