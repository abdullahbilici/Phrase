#include "check.hpp"
#include "../live/output_stream.hpp"
#include <iostream>

namespace {
using phrase::test::expect;

// Drive the two callbacks using independent virtual clocks. The test
// spans many FIFO wraps and includes both signs of oscillator error.
double measure(int inRate,int outRate,int inBlock,int outBlock,double skew,double tone) {
    phrase::OutputStream stream(inRate,outRate,inBlock,outBlock);
    float samples[512],negative[512],left[512],right[512];
    float* outputs[]{left,right,nullptr};
    int produced=0,crossings=0,n=0;
    double sum=0;
    float last=0;
    for (int f=0;f<10*outRate;f+=outBlock) {
        while (produced/(inRate*(1.+skew))<=double(f)/outRate) {
            for (int i=0;i<inBlock;++i) {
                samples[i]=float(.5*std::sin(2*std::numbers::pi*tone*(produced+i)/(inRate*(1+skew))));
                negative[i]=-samples[i];
            }
            stream.push(samples,negative,inBlock);
            produced+=inBlock;
        }
        stream.pull(outputs,3,outBlock);
        if (f<6*outRate) continue;
        for(int i=0;i<outBlock;++i) {
            expect(std::isfinite(left[i]) && left[i]==-right[i],"Stereo phase mismatch");
            if(last<0 && left[i]>=0) ++crossings;
            last=left[i];
            sum+=last*last;
            ++n;
        }
    }
    expect(!stream.drops && !stream.starves,"Clock adaptation failed");
    if(tone==1000) expect(std::abs(double(crossings)*outRate/n-tone)<.35,"Wrong pitch");
    return std::sqrt(2*sum/n);
}
}

int main() {
    for (double skew:{-.001,.001}) {
        for(auto [in,out]:{std::pair{48000,44100},{44100,96000},{96000,44100},{48000,48000}}) {
            for(auto [a,b]:{std::pair{64,512},{512,64},{64,64}})
                expect(std::abs(measure(in,out,a,b,skew,1000)-.5)<.001,"Pass band");
        }
    }
    expect(measure(48000,44100,64,256,0,23000)<.001,"Downsampling alias");
    expect(measure(96000,44100,64,256,0,22200)<.001,"High-rate alias");
    phrase::OutputStream stream(48000,44100,64,64);
    std::array<float,512> a,b,c;
    a.fill(.75f); b.fill(-.25f);
    float* out[]{c.data()};
    stream.pull(out,1,64);
    expect(c[0]==0 && !stream.starves,"Priming");
    stream.push(a.data(),b.data(),512);
    stream.pull(out,1,128);
    expect(std::abs(c[127]-.25f)<1e-5,"Mono downmix");
    stream.pull(out,1,512);
    expect(stream.starves==1 && c.back()==0,"Starvation failed to mute");
    for (int k=0;k<260;++k) stream.push(a.data(),b.data(),512);
    expect(stream.drops>0,"Overflow");
    stream.pull(out,1,64);
    stream.pull(out,1,64);
    expect(std::abs(c[63]-.25f)<1e-5,"Re-prime after overflow");
    std::cout<<"Independent output clock tests passed\n";
}
