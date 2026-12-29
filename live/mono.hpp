#pragma once
#include <string>

namespace phrase {
std::string modelHash(const std::string& id);
void installMonoModels(const std::string& directory);
}
