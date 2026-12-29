#include "bridge.hpp"
#include <cmath>
#include <map>
#include <stdexcept>
#include <vector>

namespace phrase {
namespace {
using juce::var;
using juce::String;
using juce::Identifier;
using juce::DynamicObject;
var object() { return var(new DynamicObject()); }
void require(bool ok, const char* error) {
    if (!ok) throw std::invalid_argument(error);
}
String text(const var& obj, const Identifier& key) {
    const auto& value = obj[key];
    require(value.isString() && value.toString().isNotEmpty() && value.toString().length() <= 128,
            "Expected a non-empty identifier");
    return value.toString();
}
float number(const var& v) {
    require((v.isInt() || v.isInt64() || v.isDouble()) && std::isfinite(float(v)), "Invalid number");
    return float(v);
}
bool flag(const var& node, const Identifier& key) {
    if (!node.hasProperty(key)) return false;
    require(node[key].isBool(), "Expected boolean");
    return bool(node[key]);
}
String str(std::string_view value) { return String::fromUTF8(value.data(), int(value.size())); }

var models() {
    juce::Array<var> all;
    for (const auto& model : catalog()) {
        auto item = object();
        item.getDynamicObject()->setProperty("id",str(model.id));
        item.getDynamicObject()->setProperty("name",str(model.name));
        item.getDynamicObject()->setProperty("category",str(model.category));
        juce::Array<var> parameters;
        for (const auto& p : model.parameters) {
            auto info = object();
            info.getDynamicObject()->setProperty("id",str(p.id));
            info.getDynamicObject()->setProperty("name",str(p.name));
            info.getDynamicObject()->setProperty("unit",str(p.unit));
            info.getDynamicObject()->setProperty("min",p.minimum);
            info.getDynamicObject()->setProperty("max",p.maximum);
            info.getDynamicObject()->setProperty("initial",p.initial);
            parameters.add(info);
        }
        item.getDynamicObject()->setProperty("parameters",parameters);
        all.add(item);
    }
    return all;
}
}

juce::var document(const Chain& chain) {
    auto doc = object();
    doc.getDynamicObject()->setProperty("version",1);
    juce::Array<var> nodes;
    String source("input");
    for (const auto& stage : chain) {
        auto node = object();
        node.getDynamicObject()->setProperty("id",String(stage.slot));
        node.getDynamicObject()->setProperty("model",String(stage.model));
        node.getDynamicObject()->setProperty("a",source);
        auto values = object();
        for (const auto& [key,value] : stage.settings) values.getDynamicObject()->setProperty(Identifier(String(key)),value);
        node.getDynamicObject()->setProperty("params",values);
        nodes.add(node);
        source = String(stage.slot);
    }
    doc.getDynamicObject()->setProperty("nodes",nodes);
    doc.getDynamicObject()->setProperty("output",source);
    return doc;
}

// Compile arbitrary canvas order into upstream-first steps on the control thread.
Rig compile(const var& doc, double rate, int block) {
    require(doc.isObject() && doc["version"].isInt() && int(doc["version"]) == 1, "Unsupported rig version");
    const auto* nodes = doc["nodes"].getArray();
    require(nodes && nodes->size() <= 256, "Expected up to 256 nodes");
    std::map<String,var> byId;
    for (const auto& node : *nodes) {
        const auto id = text(node,"id");
        require(id != "input" && byId.emplace(id,node).second, "Duplicate or reserved node ID");
    }
    Rig rig(rate,block);
    std::map<String,Node> ready{{"input",Rig::input}};
    constexpr Node visiting = static_cast<Node>(-1);
    auto visit = [&](auto& self, const String& id) -> Node {
        auto [entry, fresh] = ready.emplace(id,visiting);
        if (!fresh) {
            require(entry->second != visiting, "Feedback cycle");
            return entry->second;
        }
        require(byId.contains(id),"Missing source or output");
        const auto& n = byId.at(id);
        const auto model = text(n,"model");
        const auto a = self(self,text(n,"a"));
        Node index;
        require(model == "mixer" || (!n.hasProperty("b") && !n.hasProperty("balance")), "Unexpected mixer field");
        if (model == "splitter" || model == "mixer") {
            require(!flag(n,"bypass") && !n.hasProperty("params"),"Invalid routing controls");
            if (model == "splitter") index = rig.split(a);
            else index = rig.mix(a,self(self,text(n,"b")),number(n.getProperty("balance",0.5)));
        } else {
            index = rig.add(a,model.toStdString());
            if (n.hasProperty("params")) {
                const auto* params = n["params"].getDynamicObject();
                require(params != nullptr,"Expected parameter map");
                const auto& props = params->getProperties();
                for (int i=0; i<props.size(); ++i)
                    rig.setParameter(index,props.getName(i).toString().toStdString(),number(props.getValueAt(i)));
            }
            rig.setBypass(index,flag(n,"bypass"));
        }
        rig.identify(index,id.toStdString());
        rig.setMute(index,flag(n,"mute"));
        entry->second = index;
        return index;
    };
    rig.setOutput(visit(visit,text(doc,"output")));
    for (const auto& [id, node] : byId) visit(visit,id);
    rig.enableTiming(true);
    return rig;
}

juce::String Bridge::request(const String& line) {
    auto reply = object();
    try {
        var msg;
        require(juce::JSON::parse(line,msg).wasOk() && msg.isObject(),"Invalid JSON command");
        const auto op = text(msg,"op");
        if (op == "catalog") reply.getDynamicObject()->setProperty("models",models());
        else if (op=="devices") reply.getDynamicObject()->setProperty("devices",deviceList());
        else if (op=="monitor") monitor.configure(msg);
        else if (op=="meters" || op=="transport") {
            if (op=="meters") reply=monitor.levels(rate,block);
            reply.getDynamicObject()->setProperty("transport",transport.request(msg,current,block,monitor.inputGain.load()));
        }
        else if (op=="preview") reply=preview(current,text(msg,"id"),rate,block);
        else {
            if (op != "get") {
                var next;
                if (op == "apply") next = msg["rig"];
                else if (op == "preset") next = document(factoryChain(text(msg,"name").toStdString()));
                else if (op == "set") {
                    next = current.clone();
                    const auto id = text(msg,"id");
                    bool found = false;
                    for (auto& node : *next["nodes"].getArray()) {
                        if (text(node,"id") != id) continue;
                        auto values = node.getProperty("params",object());
                        values.getDynamicObject()->setProperty(Identifier(text(msg,"param")),number(msg["value"]));
                        node.getDynamicObject()->setProperty("params",values);
                        found = true;
                        break;
                    }
                    require(found,"Unknown node");
                } else throw std::invalid_argument("Unknown command");
                auto graph=compile(next,rate,block);
                require(transport.allowsLatency(graph.latencySamples()),
                        "Finish recording before changing Rig latency. Previous Rig still playing.");
                transport.stagePatch(next);
                session.publish(std::move(graph));
                current = next;
            }
            reply.getDynamicObject()->setProperty("rig",current);
        }
        reply.getDynamicObject()->setProperty("ok",true);
    } catch (const std::exception& e) {
        reply.getDynamicObject()->setProperty("ok",false);
        reply.getDynamicObject()->setProperty("error",String(e.what()));
    }
    return juce::JSON::toString(reply,true);
}
}
