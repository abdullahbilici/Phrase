#include "check.hpp"
#include "engine/session.hpp"
#include "engine/module.hpp"
#include <algorithm>
#include <array>
#include <cmath>
#include <numbers>

using namespace phrase;

void checkEq(double sr) {
    Rig r(sr,256);
    auto eq = r.add(0,"parametric-eq");
    auto undo = r.add(eq,"parametric-eq");
    auto graphic = r.add(0,"graphic-eq");
    r.setOutput(undo);
    r.setParameter(eq,"gain1",12);
    r.setParameter(undo,"gain1",-12);
    for(auto n : {eq,undo}) {
        r.setParameter(n,"freq1",800);
        r.setParameter(n,"q1",6);
    }
    r.setParameter(graphic,"hz800",-6);
    double input=0, boost=0, cut=0;
    for(int block=0;block<100;++block) {
        std::array<float,256> x;
        for(int i=0;i<256;++i)
            x[i]=float(.1*std::sin(2*std::numbers::pi*800*(block*256+i)/sr));
        auto y=r.render(x);
        for(int i=0;i<256;++i) {
            CHECK(std::abs(y[i]-x[i])<1e-6f);
            if(block<50) continue;
            input+=x[i]*x[i];
            boost+=std::pow(r.signal(eq)[i],2);
            cut+=std::pow(r.signal(graphic)[i],2);
        }
    }
    CHECK(std::abs(10*std::log10(boost/input)-12)<.01);
    CHECK(std::abs(10*std::log10(cut/input)+6)<.01);
}

void checkLimiter(double sr) {
    Rig r(sr,257);
    auto n=r.add(0,"peak-limiter");
    r.setParameter(n,"ceiling",-6);
    auto parallel=r.mix(0,n,.5);
    r.setOutput(n);
    const auto lag=std::lround(sr*.001);
    std::array<float,257> x{};
    x[0]=.1f;
    auto y=r.render(x);
    CHECK(y[lag]==.1f && r.signal(parallel)[lag]==.1f);
    CHECK(r.signal(parallel)[0]==0.f);
    x.fill(0);
    x.back()=-2.f;
    r.render(x);
    x.fill(.1f);
    y=r.render(x);
    CHECK(std::abs(y[lag-1]+std::pow(10.,-.3))<1e-6);
    CHECK(y[lag]<.026);
    for(int pass=0;pass<300;pass++) y=r.render(x);
    CHECK(y.back()>.099f);
    r.setBypass(n,true);
    for(auto v:r.render(x)) CHECK(v==.1f);
    r.setBypass(n,false);
    for(auto v:r.render(x)) CHECK(std::abs(v-.1f)<.001f);
    r.reset();
    x.fill(0);
    for(auto v:r.render(x)) CHECK(v==0);
    for(int k=0;k<50;k++) {
        for(int i=0;i<257;i++) x[i]=float(std::sin(i*.134+k)*5.);
        for(auto v:r.render(x)) CHECK(std::abs(v)<.50119f);
    }
}
void automation() {
    auto make=[](float q) {
        Rig r(48000,512);
        auto n=r.add(0,"parametric-eq");
        r.setOutput(n);
        for(auto key:{"freq1","freq2"}) r.setParameter(n,key,800);
        for(auto key:{"q1","q2"}) r.setParameter(n,key,q);
        for(auto key:{"gain1","gain2"}) r.setParameter(n,key,18);
        r.setParameter(n,"level",6);
        return r;
    };
    Session session(make(12));
    auto direct=make(12);
    float peak=0;
    for(int block=0;block<80;++block) {
        std::array<float,512> x;
        for(int i=0;i<512;i++) x[i]=float(.1*std::sin(2*std::numbers::pi*(block*512+i)/60));
        const float q=block%2 ? .3f : 12.f;
        session.publish(make(q));
        direct.setParameter(1,"q1",q);
        direct.setParameter(1,"q2",q);
        for(auto y:{session.render(x),direct.render(x)}) {
            for(float v:y) {
                CHECK(std::abs(v)<.81f);
                peak=std::max(peak,std::abs(v));
            }
        }
    }
    CHECK(peak>.785f);
}
int main() {
    automation();
    for(int sr:{44100,48000,88200,96000}) {
        checkEq(sr);
        checkLimiter(sr);
    }
}
