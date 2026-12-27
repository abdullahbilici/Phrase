#pragma once
#include <cmath>

namespace phrase {
// Keep the float division here. Multiplying by 0.05f rounds differently.
inline float gainFromDb(float db) noexcept {
    return std::pow(10.0f, db / 20.0f);
}
}
