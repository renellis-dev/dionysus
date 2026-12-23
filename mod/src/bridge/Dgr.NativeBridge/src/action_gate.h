#pragma once
#include <atomic>
#include <cstdint>

namespace dgr_native {
// Only an authenticated welcome can start the first lease. Losing it is final.
// One atomic word prevents a delayed heartbeat from clearing a concurrent stop.
class ActionGate {
    static constexpr uint64_t Waiting = 0, Stopped = UINT64_MAX;
    std::atomic<uint64_t> until{Waiting};
public:
    bool stop() { return until.exchange(Stopped) != Stopped; }
    bool waiting() const { return until.load() == Waiting; }
    bool stopped() const { return until.load() == Stopped; }
    bool check(uint64_t now, bool renew = false) {
        uint64_t old = until.load();
        for (;;) {
            if (old == Stopped) return false;
            if (old != Waiting && now >= old) {
                if (until.compare_exchange_weak(old, Stopped)) return false;
            } else if (!renew) {
                return old != Waiting;
            } else if (until.compare_exchange_weak(old, now + 2000)) {
                return true;
            }
        }
    }
};
}
