#pragma once
#include "rig.hpp"
#include <atomic>
#include <array>

namespace phrase {
// One control producer, one audio consumer. Destroy only after stopping audio.
class Session {
public:
    explicit Session(Rig initial);
    ~Session();
    Session(const Session&) = delete;
    Session& operator=(const Session&) = delete;

    // Control thread. An unconsumed edit can be superseded by a newer snapshot.
    void publish(Rig next);
    // Control-side sequence versus the revision actually adopted at render.
    std::size_t submittedRevision() const noexcept { return submitted; }
    std::size_t activeRevision() const noexcept { return active->revision; }

    // Audio thread. No locks, allocation, or reclamation here.
    std::span<const float> render(std::span<const float> input) noexcept;
    void reset() noexcept;
    // Audio thread, immediately after render. A mixed-latency transition
    // has no single delay that can align a printed recording.
    bool latencySettled() const noexcept {
        return !pending.load() && (!fading || fading->latencySamples()==active->latencySamples());
    }
    const Rig& graph() const noexcept { return *active; }
private:
    std::unique_ptr<Rig> active, fading;
    std::atomic<Rig*> pending{};
    // At most one in-flight fade and one pending edit can retire between publications.
    std::array<std::atomic<Rig*>, 3> retired{};
    std::size_t slot{}, submitted{};
    const double sampleRate;
    std::vector<float> blend;
    std::size_t length, remaining{};
};
}
