#include "monitor.hpp"
#include <algorithm>
#include <cmath>
#include <numbers>
#include <stdexcept>

namespace phrase {
using namespace juce;

// Probe a private processor so the preview never changes live delay lines or filter state.
var preview(const var& doc,const String& id,double rate,int block) {
    var node;
    for (const auto& v:*doc["nodes"].getArray()) if(v["id"].toString()==id) node=v;
    auto name=node["model"].toString().toStdString();
    auto it=std::find_if(catalog().begin(),catalog().end(),[&](auto& m){return m.id==name;});
    if(it==catalog().end()) throw std::invalid_argument("Select an effect");
    auto fx=it->create();
    fx->prepare(rate,block);
    fx->reset();
    std::vector<float> params;
    for(const auto& p:it->parameters)
        params.push_back(float(node["params"].getProperty(Identifier(String::fromUTF8(p.id.data(),int(p.id.size()))),p.initial)));
    auto cat=it->category;
    const bool frequency=cat=="eq"||cat=="cabinet"||name=="wah";
    const bool impulse=cat=="reverb"||cat=="delay";
    const bool envelope=cat=="dynamics"||cat=="modulation"||name=="auto-wah";
    constexpr double tau=2*std::numbers::pi;
    int n=frequency ? 4096 : int(rate*(impulse?4.:envelope?1.5:.06));
    std::vector<float> input(n);
    if (frequency || impulse) input.front()=1;
    else for(int i=0;i<n;++i){
        double amp=(cat=="dynamics"||name=="auto-wah")?std::pow(10.,-4.*std::abs(2.*i/n-1)):.6;
        input[i]=float(amp*std::sin(tau*200*i/rate));
    }
    auto output=input;
    for(int i=0;i<n;i+=block) fx->process(std::span(output).subspan(i,std::min(block,n-i)),params);
    Array<var> x,a,b;
    if(frequency) {
        for(int j=0;j<=160;++j){
            double f=20*std::pow(1000.,j/160.), angle=tau*f/rate;
            double c=std::cos(angle),s=std::sin(angle),u=1,v=0,re=0,im=0;
            for(float value:output) {
                re+=value*u; im+=value*v;
                auto t=u*c-v*s; v=v*c+u*s; u=t;
            }
            x.add(f); a.add(0.); b.add(20*std::log10(std::max(1e-5,std::hypot(re,im))));
        }
    } else {
        const int start=impulse||envelope?0:n-int(rate*.01);
        for(int j=0;j<256;++j){
            int pos=start+(n-start)*j/256, end=start+(n-start)*(j+1)/256;
            auto sample=[&](auto& data){
                if(!impulse&&!envelope) return data[pos];
                float peak=0;
                for(int k=pos;k<end;++k) peak=std::max(peak,std::abs(data[k]));
                return peak;
            };
            x.add(1000.*(pos-start)/rate); a.add(sample(input)); b.add(sample(output));
        }
    }
    auto* r=new DynamicObject();
    var result(r);
    r->setProperty("kind",frequency?"frequency":impulse?"impulse":envelope?"envelope":"wave");
    r->setProperty("unit",frequency?"Hz":"ms");
    r->setProperty("x",x); r->setProperty("input",a); r->setProperty("output",b);
    return result;
}
}
