#include "check.hpp"
#include "engine/module.hpp"
#include "engine/session.hpp"
#include <algorithm>
#include <array>
#include <cmath>
#include <iostream>
#include <numbers>

namespace phrase { void addSweep(Catalog&); }
using namespace phrase;
constexpr double tau = 2 * std::numbers::pi;
using Signal = std::vector<float>;

Signal tone(int rate, double hz) {
    Signal x(rate);
    for (int i=0; i<rate; ++i) x[i] = .25f * std::sin(tau * i * hz / rate);
    return x;
}

void blocks(Processor& processor, Signal& x, const Signal& params, std::size_t n) {
    for (std::size_t k=0; k<x.size(); k+=n)
        processor.process(std::span(x).subspan(k, std::min(n, x.size()-k)), params);
}

double energy(const Signal& x, int from, int to) {
    double sum = 0;
    for (int i=from; i<to; ++i) sum += double(x[i])*x[i];
    return sum;
}

double gain(Processor& p, int rate, double hz, const Signal& params) {
    auto x = tone(rate, hz);
    const auto reference = energy(x, rate/2, rate);
    p.reset();
    blocks(p, x, params, 64);
    return std::sqrt(energy(x, rate/2, rate)/reference);
}

void response(const Model& model, Processor& p, int rate) {
    if (model.id=="phaser") {
        const Signal params{1,800,0,0,50};
        // Four identical stages rotate by pi and 3*pi at these frequencies.
        for (double angle : {tau/16, 3*tau/16}) {
            const double notch = rate/std::numbers::pi *
                std::atan(std::tan(std::numbers::pi*800/rate)*std::tan(angle));
            CHECK(gain(p, rate, notch, params)<1e-5);
        }
        CHECK(std::abs(gain(p, rate, 800, params)-1)<1e-5);
    } else if (model.id=="flanger") {
        for (int hz : {250,750,1250})
            CHECK(gain(p, rate, hz, {1,2,0,0,50})<.0001);
        CHECK(std::abs(gain(p, rate, 500, {1,2,0,0,50})-1)<.0001);
        for (int sign : {-1,1}) {
            p.reset();
            Signal x(rate);
            x[0]=1;
            blocks(p,x,{1,2,0,float(sign*60),100},64);
            CHECK(x[std::lround(.004*rate)] * sign > .05);
            CHECK(energy(x,rate/2,rate)<1e-14);
        }
    } else if (model.id=="vibrato") {
        const auto delay = std::lround(.003*rate);
        CHECK(p.latencySamples()==std::size_t(delay));
        auto x = tone(rate, 440);
        const auto copy = x;
        p.reset();
        blocks(p,x,{5,0},64);
        CHECK(std::equal(x.begin()+delay,x.end(),copy.begin()));
        for (float speed : {2.f,5.f,10.f}) {
            p.reset();
            x = copy;
            blocks(p,x,{speed,60},64);
            // Independently recover periods from interpolated rising crossings.
            double previous = 0, high = 0, low = 0;
            for (int i=rate/10; i<rate; ++i) {
                if (x[i-1]>=0 || x[i]<0) continue;
                const double now = i-double(x[i])/(x[i]-x[i-1]);
                if (previous>0) {
                    const double cents = 1200*std::log2(rate/(440*(now-previous)));
                    high = std::max(high,cents);
                    low = std::min(low,cents);
                }
                previous=now;
            }
            CHECK(std::abs(high-60)<.3);
            CHECK(low < -61 && low > -63);
        }
    } else if (model.id=="harmonic-tremolo") {
        for (int hz : {100,6400}) {
            p.reset();
            auto x=tone(rate,hz);
            blocks(p,x,{1,100,800},64);
            const auto a=energy(x,rate/5,3*rate/10), b=energy(x,7*rate/10,4*rate/5);
            CHECK(hz==100 ? a>25*b : b>25*a);
            p.reset();
            x=tone(rate,hz);
            blocks(p,x,{4,0,800},64);
            CHECK(x==tone(rate,hz));
        }
    } else CHECK(false);
}

// Exercise the real Session parameter ramp, including an edit at the
// maximum tap excursion where ramping amplitude alone gives a pitch spike.
void vibratoAutomation() {
    auto graph = [](float hz, float depth) {
        Rig rig(48000,64);
        auto node = rig.add(0,"vibrato");
        rig.setOutput(node);
        rig.setParameter(node,"depth",depth);
        rig.setParameter(node,"rate",hz);
        return rig;
    };
    for (int phase=0; phase<8; ++phase) {
        Session s(graph(2,60));
        std::array<float,64> block;
        const int change=(24000+phase*3000+63)/64;
        double prev=0, last=0;
        for (int k=0; k<change+1400; ++k) {
            const int age=k-change;
            if (age==0) s.publish(graph(10,60));
            if (age==240) s.publish(graph(2,60));
            if (age==640) s.publish(graph(2,0));
            for (int j=0;j<64;++j) block[j]=float(.1*std::sin(tau*(k*64+j)/48));
            auto data=s.render(block);
            for (int j=0;j<64;++j) {
                const double v=data[j];
                if (prev<0 && v>=0) {
                    const double now=k*64+j-v/(v-prev);
                    if (age>=0) {
                        const double cents=1200*std::log2(48/(now-last));
                        CHECK(cents>=-62.5 && cents<=60.5);
                        if (age>=1350) CHECK(std::abs(cents)<.05);
                    }
                    last=now;
                }
                prev=v;
            }
        }
    }
}

int main() {
    vibratoAutomation();
    Catalog models;
    addSweep(models);
    CHECK(models.size()==4);
    for (const int rate : {44100,48000,88200,96000}) {
        for (const auto& model : models) {
            auto p = model.create();
            p->prepare(rate,512);
            Signal params;
            for (const auto& k:model.parameters) params.push_back(k.initial);
            auto x=tone(rate,493.88);
            blocks(*p,x,params,512);
            for (auto n : {1,32,64,127,256}) {
                p->reset();
                auto y=tone(rate,493.88);
                blocks(*p,y,params,n);
                CHECK(x==y);
            }
            p->reset();
            auto y=tone(rate,493.88);
            for (std::size_t j=0;j<y.size();j+=127) {
                for (std::size_t k=0;k<params.size();++k)
                    params[k]=((j/127)>>k)&1 ? model.parameters[k].maximum : model.parameters[k].minimum;
                p->process(std::span(y).subspan(j,std::min<std::size_t>(127,y.size()-j)),params);
            }
            for (float v:y) CHECK(std::isfinite(v) && std::abs(v)<1);
            p->reset();
            std::fill(y.begin(),y.end(),0.f);
            blocks(*p,y,params,512);
            for (float v:y) CHECK(v==0);
            response(model,*p,rate);
            std::cout<<rate<<" "<<model.name<<" OK\n";
        }
    }
}
