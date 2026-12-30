#pragma once
#include <stdexcept>

namespace phrase::test {
inline void expect(bool condition, const char* message) {
    if (!condition) throw std::runtime_error(message);
}
}

// Keep checks active in release builds.
#define CHECK(expr) ::phrase::test::expect(static_cast<bool>(expr), #expr)
