# Compile the NAM implementations directly into the host. Model parsers
# register at static initialization and can be stripped from a static library.
FetchContent_Declare(namcore
    URL https://codeload.github.com/sdatkinson/NeuralAmpModelerCore/tar.gz/refs/tags/v0.6.2
    URL_HASH SHA256=c5431689c06970f4314d7457558b0de6a399a7a2ec373cd9c41a3a28517ed4af
    SOURCE_SUBDIR unused)
FetchContent_Declare(nam_eigen
    URL https://gitlab.com/libeigen/eigen/-/archive/3.4.0/eigen-3.4.0.tar.gz
    URL_HASH SHA256=8586084f71f9bde545ee7fa6d00288b264a2b7ac3607b974e54d13e7162c1c72
    SOURCE_SUBDIR unused)
FetchContent_MakeAvailable(namcore nam_eigen)
file(GLOB nam_sources "${namcore_SOURCE_DIR}/NAM/*.cpp" "${namcore_SOURCE_DIR}/NAM/wavenet/*.cpp")
add_library(phrase_nam OBJECT ${nam_sources})
target_compile_features(phrase_nam PUBLIC cxx_std_20)
if(MSVC)
    # WaveNet's Eigen specializations can exceed the COFF section limit.
    target_compile_options(phrase_nam PRIVATE /bigobj)
endif()
target_compile_definitions(phrase_nam PUBLIC NAM_SAMPLE_FLOAT NAM_ENABLE_A2_FAST)
target_include_directories(phrase_nam SYSTEM PUBLIC
    "${namcore_SOURCE_DIR}" "${namcore_SOURCE_DIR}/Dependencies/nlohmann" "${nam_eigen_SOURCE_DIR}")
target_link_libraries(phrase_live PRIVATE phrase_nam juce::juce_dsp juce::juce_cryptography)
target_sources(phrase_live PRIVATE live/mono.cpp)
# Ship regular model files alongside the host, also for multi-config builds.
# Recheck on every build so a missing file is restored without a relink.
add_custom_target(phrase_models
    COMMAND ${CMAKE_COMMAND} -E make_directory "$<TARGET_FILE_DIR:phrase_live>/Models"
    COMMAND ${CMAKE_COMMAND} -E copy_if_different
        "${CMAKE_CURRENT_LIST_DIR}/catalog.json"
        "${namcore_SOURCE_DIR}/example_models/A2.nam"
        "${juce_SOURCE_DIR}/examples/Assets/guitar_amp.wav"
        "$<TARGET_FILE_DIR:phrase_live>/Models"
    VERBATIM)
add_dependencies(phrase_live phrase_models)
configure_file("${namcore_SOURCE_DIR}/LICENSE" NAM-LICENSE.txt COPYONLY)
configure_file("${nam_eigen_SOURCE_DIR}/COPYING.MPL2" Eigen-LICENSE.txt COPYONLY)
configure_file("${juce_SOURCE_DIR}/LICENSE.md" JUCE-LICENSE.md COPYONLY)
