#pragma once
#include <algorithm>
#include <array>
#include <cmath>
#include <complex>
#include <cstdint>
#include <numbers>
#include <span>

namespace phrase {
struct PitchCandidate {
    double hz{}, confidence{};
};

struct PitchReading {
    std::uint64_t frame{}; // Centre of the observed 10 ms interval, in engine samples.
    double hz{}, level{}, confidence{}; // Hz is set only for an accepted single pitch. Level is linear RMS.
    bool onset{};
    std::array<PitchCandidate,6> candidates{};
    unsigned count{};
    bool uncertain{}; // Sound present but no stable explanation yet.
};

namespace pitch {
// Consumer-side transform. Roots and window coefficients are shared across
// frames. A windowed sinc low-pass keeps treble from folding into
// the note range during decimation. The input has a fixed rate per session.
class Spectrum {
    static constexpr int size=2048;
    using Complex=std::complex<float>;
    std::array<Complex,size/2> roots;
    std::array<unsigned,size> reverse{};
    std::array<Complex,size> work;
    std::array<float,1024> window;
    std::array<float,65> fir{};
    int width{};
public:
    struct Peak { double hz, amplitude; };
    std::array<Peak,32> peaks{};
    int count{};
    Spectrum() {
        for (int i=0;i<size/2;++i)
            roots[i]=std::polar(1.f,float(-2*std::numbers::pi*i/size));
        for (int i=1;i<size;++i)
            reverse[i]=(reverse[i/2]>>1)|((i&1)*(size/2));
    }
    void analyse(std::span<const float> signal,double rate) {
        const int stride=int(rate/12000);
        const double bin=rate/(stride*size);
        const int n=int(signal.size())/stride;
        const int radius=4*stride;
        if (n!=width) {
            width=n;
            for (int j=-radius;j<=radius;++j) {
                const auto x=std::numbers::pi*j/stride;
                const auto sinc=j ? std::sin(.58*x)/x : .58;
                fir[j+radius]=float(sinc*(.5+.5*std::cos(std::numbers::pi*j/radius)));
            }
            for (int i=0;i<n;++i)
                window[i]=float((.5-.5*std::cos(2*std::numbers::pi*i/n))*4/(n*stride));
        }
        work.fill({});
        for (int i=4;i<n-4;++i) {
            const auto* input=signal.data()+i*stride-radius;
            float sum=0;
            for (int j=0;j<radius;++j) sum+=(input[j]+input[2*radius-j])*fir[j];
            sum+=input[radius]*fir[radius];
            work[reverse[i]]=sum*window[i];
        }
        for (int half=1;half<size;half*=2) {
            for (int i=0;i<size;i+=2*half) {
                for (int j=0;j<half;++j) {
                    const auto z=work[i+j+half]*roots[j*(size/2/half)];
                    work[i+j+half]=work[i+j]-z;
                    work[i+j]+=z;
                }
            }
        }
        count=0;
        float a=0,b=0;
        for (int i=1;i*bin<4500;++i) {
            const float c=std::norm(work[i]);
            if (b>a && b>=c && b>1e-7f) {
                const double offset=.5*(a-c)/(a-2*b+c);
                const Peak peak{(i-1+offset)*bin,std::sqrt(b)};
                if (peak.hz>=59) {
                    int k=count;
                    while (k && peaks[k-1].amplitude<peak.amplitude) {
                        if (k<int(peaks.size())) peaks[k]=peaks[k-1];
                        --k;
                    }
                    if (k<int(peaks.size())) {
                        peaks[k]=peak;
                        if (count<int(peaks.size())) ++count;
                    }
                }
            }
            a=b;b=c;
        }
    }
    double near(double f,double tolerance) const {
        for (int i=0;i<count;++i)
            if (std::abs(peaks[i].hz-f)<tolerance) return peaks[i].amplitude;
        return 0;
    }
};

class Evidence {
    std::array<float,5760> history{};
    std::array<PitchCandidate,6> previous{};
    unsigned previousCount{};
    double lastMono{};
    Spectrum recent, longView;
    static bool harmonic(double f,double root) {
        const auto h=std::round(f/root);
        return h>=1 && std::abs(f-h*root)<std::max(h==1 ? 12. : 8.,.018*f);
    }
public:
    void forget() { lastMono=0; previousCount=0; }
    void clear() { history.fill(0); forget(); }
    void append(std::span<const float> x) {
        std::move(history.begin()+x.size(),history.end(),history.begin());
        std::copy(x.begin(),x.end(),history.end()-x.size());
    }
private:
    static bool covered(const PitchReading& r,double f) {
        for (unsigned k=0;k<r.count;++k)
            if (harmonic(f,r.candidates[k].hz)) return true;
        return false;
    }

    // A partial can mask the fundamental of another string. Require two
    // higher partials at the competing period before splitting. The short
    // view has already confirmed energy in this region.
    void maskedRoot(PitchReading& r,double f,double loud) const {
        for (int j=0;j<longView.count;++j) {
            const auto q=longView.peaks[j];
            if (q.amplitude<.09*loud) break;
            const double root=q.hz/3;
            if (root<60 || std::abs(root-f)>20 || longView.near(2*root,6)<.1*loud) continue;
            if (covered(r,root)) continue;
            r.candidates[r.count++]={root,.75};
            return;
        }
    }

    // Two low fundamentals can be closer than the main lobe of the 60 ms
    // window. Their third partials are three times as far apart.
    bool splitLow(PitchReading& r,double f,double loud) const {
        std::array<double,2> inferred{};
        int found=0;
        for (int j=0;j<longView.count && found<2;++j) {
            const auto q=longView.peaks[j];
            if (q.amplitude<.05*loud) break;
            const double root=q.hz/3;
            if (root<60 || std::abs(root-f)>22) continue;
            if (longView.near(2*root,6)<.045*loud && longView.near(4*root,7)<.04*loud) continue;
            if (found && std::abs(inferred[0]-root)<9) continue;
            inferred[found++]=root;
        }
        if (found<2 || r.count+2>r.candidates.size()) return false;
        for (double root:inferred)
            if (!covered(r,root)) r.candidates[r.count++]={root,.8};
        return true;
    }

    void analyse(PitchReading& r,double rate) {
        auto signal=std::span(history);
        const double prior=lastMono; lastMono=0;
        recent.analyse(signal.last(std::lround(rate*.03)),rate);
        const double yin=r.hz, quality=r.confidence;
        r.hz=r.confidence=0;
        r.uncertain=true;
        if (!recent.count || recent.peaks[0].amplitude<r.level*.38) return;
        const double top=recent.peaks[0].amplitude;
        auto mono=[&](double f, double score) {
            lastMono=r.hz=f;
            r.confidence=score;
            r.uncertain=false;
            r.candidates[0]={f,score};
            r.count=1;
        };
        // A strong periodicity alone can be the beat of two strings.
        // Partial 5 distinguishes a missing fundamental from a 2:3 pair.
        bool supported=false;
        if (yin) {
            int support=0;
            for (int h:{2,3,4,5})
                if (recent.near(h*yin,std::max(20.,.025*h*yin))>.085*top) ++support;
            supported=recent.near(yin,std::max(22.,.03*yin))>.07*top ||
                (support>=3 && recent.near(5*yin,std::max(18.,.05*yin))>.035*top) ||
                (prior && std::abs(prior-yin)<.04*yin && recent.near(2*yin,20)>.8*top && recent.near(3*yin,15)<.18*top);
            bool clash=false;
            for (int i=0;i<recent.count;++i) {
                auto p=recent.peaks[i];
                if (p.amplitude<.2*top) break;
                if (!harmonic(p.hz,yin)) clash=true;
            }
            if (supported&&!clash&&quality>.99) return mono(yin,quality);
        }
        longView.analyse(signal.last(std::lround(rate*.06)),rate);
        if (!longView.count) return;
        const double loud=longView.peaks[0].amplitude;
        if (loud<.17*top) return;
        std::array<Spectrum::Peak,24> tones{};
        int n=0;
        for (int i=0;i<longView.count&&n<int(tones.size());++i) {
            auto p=longView.peaks[i];
            if (p.amplitude<.075*loud) break;
            const bool present=recent.near(p.hz,std::max(36.,.035*p.hz))>.06*top ||
                (longView.near(2*p.hz,10)>.05*loud && recent.near(2*p.hz,24)>.04*top);
            if (p.hz<1420 && p.amplitude>.001 && present)
                tones[n++]=p;
        }
        std::sort(tones.begin(),tones.begin()+n,[](auto a,auto b) {return a.hz<b.hz;});
        for (int i=0;i<n && r.count<r.candidates.size();++i) {
            auto p=tones[i];
            if (covered(r,p.hz)) {
                if (p.amplitude>.35*loud) maskedRoot(r,p.hz,loud);
                continue;
            }
            if (p.amplitude<.16*loud && longView.near(2*p.hz,12)<.025*loud) continue;
            if (p.hz<250 && p.amplitude>.35*loud && splitLow(r,p.hz,loud)) continue;
            r.candidates[r.count++]={p.hz,.65+.3*p.amplitude/loud};
        }
        if (supported) {
            bool extra=false;
            for (unsigned k=0;k<r.count;++k) {
                auto p=r.candidates[k];
                if (!harmonic(p.hz,yin)) extra=true;
                if (p.hz>yin && p.hz<yin*1.4&&p.hz-yin>9&&r.count>=2) extra=true;
            }
            if (!extra) return mono(yin,quality);
        }
        if (r.count>=2)r.uncertain=false;
        else if (r.count==1 && recent.near(r.candidates[0].hz,20)>.5*top &&
                 (!prior || std::abs(r.candidates[0].hz-2*prior)>.08*prior))
            mono(r.candidates[0].hz,.8);
        else r.count=0;
    }
public:
    // Require adjacent evidence for simultaneous notes. Never promote an
    // isolated survivor to a confident mono reading during a transition.
    void resolve(PitchReading& r,double rate) {
        analyse(r,rate);
        const auto raw=r.candidates;
        const auto n=r.count;
        if (n>=2) {
            r.count=0;
            for (unsigned i=0;i<n;++i) {
                auto c=raw[i];
                for (unsigned j=0;j<previousCount;++j) {
                    if (std::abs(c.hz-previous[j].hz)<std::max(5.,.035*c.hz)) {
                        r.candidates[r.count++]=c;
                        break;
                    }
                }
            }
            if (r.count<2) {
                r.count=0;
                r.uncertain=true;
            }
        }
        previous=raw;
        previousCount=n;
    }
};
}
}
