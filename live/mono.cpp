#include "mono.hpp"
#include "mono_rate.hpp"
#include "engine/module.hpp"
#include <NAM/get_dsp.h>
#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_dsp/juce_dsp.h>
#include <iostream>
#include <map>
#include <juce_cryptography/juce_cryptography.h>

namespace phrase {
namespace {
using Json = nlohmann::json;
float gain(float db) { return std::pow(10.f, db * .05f); }

class Capture final : public Processor {
    std::unique_ptr<nam::DSP> amp;
    std::vector<float> input, output, returned;
    MonoRate toAmp, fromAmp;
    int carry{};
    std::size_t latency{};
    float dc{}, pole{};
public:
    explicit Capture(const Json& model) : amp(nam::get_dsp(model, {.prewarm=false})) {
        if (!amp || amp->NumInputChannels()!=1 || amp->NumOutputChannels()!=1)
            throw std::invalid_argument("Expected a mono NAM model");
    }
    void prepare(double rate, std::size_t block) override {
        const auto trained = amp->GetExpectedSampleRate();
        const double native = trained > 0 ? trained : 48000.;
        if (!std::isfinite(native) || native < 8000 || native > 192000 || native != std::round(native))
            throw std::invalid_argument("Unsupported NAM sample rate");
        const int hz = int(std::round(rate));
        const int maximum = int(std::ceil(block*native/hz));
        latency = 0;
        if (hz != native) {
            toAmp.prepare(hz,int(native));
            fromAmp.prepare(int(native),hz);
            latency = std::lround(MonoRate::delay*(1+hz/native));
            input.resize(maximum);
            // Two ceil-rounded counts can leave less than one model frame
            // of host-rate samples for the next callback.
            returned.resize(block + std::size_t(std::ceil(hz/native)) + 1);
        }
        output.resize(maximum);
        pole = float(-std::expm1(-2 * juce::MathConstants<double>::pi * 16 / rate));
        amp->Reset(native, maximum);
        reset();
    }
    // NAM Reset can allocate. Prepare prewarms on the control thread.
    bool drainOnBypass() const noexcept override { return true; }
    std::size_t latencySamples() const noexcept override { return latency; }
    void reset() noexcept override {
        dc = 0;
        carry = 0;
        toAmp.reset();
        fromAmp.reset();
    }
    void process(std::span<float> samples, std::span<const float> p) noexcept override {
        const float drive = gain(p[0]), level = gain(p[1]);
        for (auto& x : samples) x *= drive;
        auto* in = latency ? input.data() : samples.data();
        auto* out = output.data();
        const int count = latency ? toAmp.convert(samples,in) : int(samples.size());
        if (count) amp->process(&in, &out, count);
        if (latency) {
            carry += fromAmp.convert(std::span(output).first(count),returned.data()+carry);
            carry -= int(samples.size());
            out = returned.data();
        }
        for (auto& x : samples) {
            const float y = *out++;
            dc += pole * (y - dc);
            x = level * (y - dc);
        }
        if (carry > 0) std::copy_n(out,carry,returned.data());
    }
};

struct Impulse {
    juce::AudioBuffer<float> audio;
    double rate{};
    explicit Impulse(std::unique_ptr<juce::InputStream> input) {
        if (!input) throw std::invalid_argument("Unreadable IR");
        juce::WavAudioFormat wav;
        std::unique_ptr<juce::AudioFormatReader> reader(wav.createReaderFor(input.release(), true));
        if (!reader || reader->sampleRate < 8000 || reader->sampleRate > 384000 ||
            reader->numChannels != 1 || reader->lengthInSamples < 1 ||
            reader->lengthInSamples > 2*reader->sampleRate)
            throw std::invalid_argument("Expected a mono cabinet WAV up to two seconds");
        rate = reader->sampleRate;
        audio.setSize(1, std::min(int(reader->lengthInSamples), int(rate*.125)));
        if (!reader->read(&audio,0,audio.getNumSamples(),0,true,false))
            throw std::invalid_argument("Cannot read cabinet WAV");
        float peak = 0;
        for (auto x : std::span(audio.getReadPointer(0), audio.getNumSamples())) {
            if (!std::isfinite(x)) throw std::invalid_argument("Invalid IR sample");
            peak = std::max(peak,std::abs(x));
        }
        if (peak == 0) throw std::invalid_argument("Silent cabinet IR");
    }
};

class CabinetIR final : public Processor {
    juce::dsp::Convolution convolution;
    double rate{};
    float bass{}, treble{};
public:
    explicit CabinetIR(const Impulse& ir) {
        using C = juce::dsp::Convolution;
        auto copy = ir.audio;
        convolution.loadImpulseResponse(std::move(copy),ir.rate,C::Stereo::no,C::Trim::yes,C::Normalise::yes);
    }
    void prepare(double hz, std::size_t block) override {
        rate = hz;
        convolution.prepare({rate, juce::uint32(block), 1});
    }
    bool drainOnBypass() const noexcept override { return true; }
    void reset() noexcept override {
        convolution.reset();
        bass = treble = 0;
    }
    void process(std::span<float> samples, std::span<const float> p) noexcept override {
        auto* data = samples.data();
        juce::dsp::AudioBlock<float> block(&data,1,samples.size());
        convolution.process(juce::dsp::ProcessContextReplacing<float>(block));
        const auto coeff = [this](float hz) {
            return float(-std::expm1(-2 * juce::MathConstants<double>::pi * hz / rate));
        };
        const float lo = coeff(p[0]), hi = coeff(p[1]), level = gain(p[2]);
        for (auto& x : samples) {
            bass += lo * (x - bass);
            treble += hi * (x - bass - treble);
            x = level * treble;
        }
    }
};

Model capture(std::string id, std::string name, Json model) {
    auto data = std::make_shared<const Json>(std::move(model));
    return {id,name,"amp",{{"gain","Input","dB",-24,24,0},{"master","Level","dB",-36,18,0}},
            [data]{ return std::make_unique<Capture>(*data); }};
}

Model cabinet(std::string id, std::string name, std::unique_ptr<juce::InputStream> input) {
    auto ir = std::make_shared<const Impulse>(std::move(input));
    return {id,name,"cabinet",{{"low-cut","Low Cut","Hz",20,200,55},
                               {"high-cut","High Cut","Hz",3000,18000,12000},
                               {"level","Level","dB",-30,24,0}},
            [ir]{ return std::make_unique<CabinetIR>(*ir); }};
}

std::map<std::string,std::string> hashes;

void loadModel(Catalog& models, const juce::File& file, const std::string& id, const std::string& name) {
    try {
        if (!file.existsAsFile() || file.getSize() > 16*1024*1024)
            throw std::invalid_argument("Missing or oversized model");
        juce::MemoryBlock data;
        if (!file.loadFileAsData(data) || !data.getSize()) throw std::invalid_argument("Unreadable model");
        if (file.hasFileExtension("nam")) {
            auto m = capture(id, name, Json::parse(data.toString().toStdString()));
            m.create();
            models.push_back(std::move(m));
        } else {
            models.push_back(cabinet(id, name, std::make_unique<juce::MemoryInputStream>(data,false)));
        }
        hashes.try_emplace(id, juce::SHA256(data).toHexString().toStdString());
    } catch (const std::exception& e) {
        std::cerr << "Skipping " << file.getFileName() << ": " << e.what() << '\n';
    }
}

void loadBundled(Catalog& models, const juce::File& folder) {
    const auto manifest = folder.getChildFile("catalog.json");
    if (folder.isSymbolicLink() || !manifest.existsAsFile() || manifest.isSymbolicLink() || manifest.getSize() > 64*1024) {
        std::cerr << "Missing or invalid model catalog\n";
        return;
    }
    const auto entries = Json::parse(manifest.loadFileAsString().toStdString(), nullptr, false);
    if (!entries.is_array() || entries.size() > 128) {
        std::cerr << "Invalid model catalog\n";
        return;
    }
    for (const auto& entry : entries) {
        try {
            const auto id = entry.at("id").get<std::string>();
            const auto name = entry.at("name").get<std::string>();
            const auto path = entry.at("file").get<std::string>();
            // Keep user IDs reserved and allow only files directly in Models.
            if (id.empty() || id.size() > 128 || id.starts_with("user-") ||
                id.find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789-") != std::string::npos ||
                name.empty() || name.size() > 128 || name.find('\0') != std::string::npos ||
                path.empty() || path.size() > 255 || path.front() == '~' ||
                path.find_first_of("/\\:") != std::string::npos || path.find('\0') != std::string::npos)
                throw std::invalid_argument("Invalid model entry");
            const auto file = folder.getChildFile(juce::String::fromUTF8(path.c_str()));
            if (file.isSymbolicLink() || !file.hasFileExtension("nam;wav"))
                throw std::invalid_argument("Invalid model file");
            loadModel(models, file, id, name);
        } catch (const std::exception& e) {
            std::cerr << "Skipping catalog entry: " << e.what() << '\n';
        }
    }
}
}

std::string modelHash(const std::string& id) {
    const auto it=hashes.find(id);
    return it==hashes.end() ? std::string{} : it->second;
}

void installMonoModels(const std::string& directory) {
    hashes.clear();
    Catalog models;
    loadBundled(models, juce::File::getSpecialLocation(juce::File::currentExecutableFile)
                            .getSiblingFile("Models"));
    if (!directory.empty()) {
        const juce::File folder(juce::String::fromUTF8(directory.c_str()));
        for (const auto& file : folder.findChildFiles(juce::File::findFiles,false)) {
            if (!file.hasFileExtension("nam;wav")) continue;
            const auto id = "user-" + juce::String::toHexString(file.getFileName().hashCode64()).toStdString();
            const auto prefix = file.hasFileExtension("nam") ? "NAM " : "IR ";
            loadModel(models, file, id, prefix + file.getFileNameWithoutExtension().toStdString());
        }
    }
    installHostModels(std::move(models));
}
}
