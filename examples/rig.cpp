#include "engine/factory.hpp"
#include <stdexcept>
#include <array>
#include <iostream>
#include <string_view>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

int main(int argc, char** argv) try {
    using namespace phrase;
    if (argc < 2 || std::string_view(argv[1]) != "--stream") {
        for (const auto& model : catalog())
            std::cout << model.category << " / " << model.name << " (" << model.id << ")\n";
        std::cout << "Use --stream with 48 kHz mono native float32 stdin and stdout.\n";
        for (auto name : {"clean","rhythm","lead"}) {
            std::cout << name;
            for (auto& stage : factoryChain(name))
                std::cout << " " << stage.slot << "=" << stage.model;
            std::cout << "\n";
        }
        std::cout << "Example: --stream lead drive=hard-distortion delay=digital-delay\n";
        return 0;
    }
#ifdef _WIN32
    _setmode(_fileno(stdin), _O_BINARY);
    _setmode(_fileno(stdout), _O_BINARY);
#endif
    auto rig = [&] {
        if (argc > 2) {
            auto chain = factoryChain(argv[2]);
            for (int i = 3; i < argc; ++i) {
                std::string_view edit(argv[i]);
                const auto at = edit.find('=');
                if (at == edit.npos) throw std::invalid_argument("Expected slot=model");
                replace(chain, edit.substr(0, at), edit.substr(at + 1));
            }
            return buildChain(chain, 48000, 64);
        }
        Rig rig(48000, 64);
        auto fork = rig.split(rig.add(Rig::input, "compressor"));
        auto clean = rig.add(rig.add(fork, "clean-amp"), "open-1x12");
        auto drive = rig.add(fork, "soft-overdrive");
        rig.setParameter(drive, "drive", 16);
        auto crunch = rig.add(rig.add(drive, "crunch-amp"), "closed-4x12");
        rig.setOutput(rig.mix(clean, crunch, 0.35f));
        return rig;
    }();

    std::array<float, 64> block{};
    while (std::cin.read(reinterpret_cast<char*>(block.data()), sizeof block) || std::cin.gcount()) {
        if (std::cin.gcount() % sizeof(float)) return 1;
        const auto samples = std::size_t(std::cin.gcount()) / sizeof(float);
        const auto result = rig.render(std::span(block).first(samples));
        if (!std::cout.write(reinterpret_cast<const char*>(result.data()), result.size_bytes())) return 1;
    }
    return std::cin.eof() ? 0 : 1;
}
catch (const std::exception& error) {
    std::cerr << error.what() << "\n";
    return 2;
}
