// Included inside ue5_bridge.cpp. All state here belongs to the game thread.
// Never expose arbitrary ProcessEvent calls, including during lease cleanup.
struct DilationParams {
    uint64_t world;
    float value;
    uint32_t padding;
};
static_assert(sizeof(DilationParams) == 16 && offsetof(DilationParams, value) == 8);

bool ObjectNamed(uint64_t obj, const char* name) {
    uint32_t index;
    return IsLikelyUserPtr(obj) && Rd(obj + kOffUObjectNamePrivate, index) &&
        FNameEqualsAsciiIgnoreCaseSeh(index, name, std::strlen(name));
}

struct DilationBindings {
    uint64_t cdo = 0, setter = 0, getter = 0;

    static bool FunctionMatches(uint64_t fn, uint64_t owner, const char* name, const char* value) {
        uint64_t outer;
        uint32_t flags;
        uint16_t size;
        // Native static UFunction. ParmsSize can exclude the last four bytes of alignment.
        return IsUObjectSubclassOfAsciiSeh(fn, "Function") && ObjectNamed(fn, name) &&
            Rd(fn + 0x20, outer) && outer == owner &&
            Rd(fn + 0xB0, flags) && (flags & 0x2400) == 0x2400 &&
            Rd(fn + 0xB6, size) && (size == 12 || size == sizeof(DilationParams)) &&
            FindPropertyOffsetSeh(fn, 1, "WorldContextObject") == 0 &&
            FindPropertyOffsetSeh(fn, 1, value) == 8;
    }

    bool Valid() const {
        uint64_t cls;
        uint32_t flags;
        return IsValidUObjectSeh(cdo) && ObjectNamed(cdo, "Default__GameplayStatics") &&
            Rd(cdo + 8, flags) && (flags & 0x10) && // RF_ClassDefaultObject
            Rd(cdo + kOffUObjectClassPrivate, cls) && IsValidUObjectSeh(cls) && ObjectNamed(cls, "GameplayStatics") &&
            FunctionMatches(setter, cls, "SetGlobalTimeDilation", "TimeDilation") &&
            FunctionMatches(getter, cls, "GetGlobalTimeDilation", "ReturnValue");
    }

    bool Resolve() {
        if (Valid()) return true;
        *this = {};
        int32_t count;
        uint64_t chunks;
        if (!Rd(g_moduleBase + g_profile->GUObjectArrayNumElements, count) || count <= 0 || count > 2000000 ||
            !Rd(g_moduleBase + g_profile->GUObjectArrayObjects, chunks) || !IsLikelyUserPtr(chunks)) return false;

        // Batch the slot reads. Avoid per-object raw pointer dereferences, even for name lookups.
        struct Item { uint64_t flags, obj, serial; } items[256];
        static_assert(sizeof(Item) == kOffFUObjectItemSize);
        uint64_t chunk = 0;
        for (int32_t i = 0; i < count; i += 256) {
            const int32_t slot = i % kGUObjectChunkSize;
            if (!slot && (!Rd(chunks + (i / kGUObjectChunkSize) * 8ULL, chunk) || !IsLikelyUserPtr(chunk)))
                return false;
            const int32_t n = count - i < 256 ? count - i : 256;
            if (!SafeReadMemorySeh(chunk + slot * sizeof(Item), items, n * sizeof(Item))) return false;
            for (int32_t j = 0; j < n; ++j) {
                const auto obj = items[j].obj;
                if (!IsLikelyUserPtr(obj) || ((items[j].flags >> 32) & kUObjectGarbageMaskHigh32)) continue;
                uint32_t index;
                if (!Rd(obj + kOffUObjectNamePrivate, index)) continue;
                if (!cdo && FNameEqualsAsciiIgnoreCaseSeh(index, "Default__GameplayStatics", sizeof("Default__GameplayStatics")-1))
                    cdo = obj;
                else if (!setter && FNameEqualsAsciiIgnoreCaseSeh(index, "SetGlobalTimeDilation", sizeof("SetGlobalTimeDilation")-1))
                    setter = obj;
                else if (!getter && FNameEqualsAsciiIgnoreCaseSeh(index, "GetGlobalTimeDilation", sizeof("GetGlobalTimeDilation")-1))
                    getter = obj;
                if (cdo && setter && getter) return Valid();
            }
        }
        return false;
    }
};

struct DilationState {
    DilationBindings binding;
    uint64_t retryAt = 0;
    float lastRate = 1;
    bool needsRestore = false;
    bool waitingForWorld = false;

    bool Apply(float rate) {
        if (!IsOnGameThread() || !(rate >= 1 && rate <= 10)) return false;
        if (rate == 1 && !needsRestore) return true;
        if (rate > 1 && !ActionsAllowed()) return false;
        const uint64_t world = g_lastWorld.load(std::memory_order_acquire);
        if (!IsUObjectSubclassOfAsciiSeh(world, "World")) {
            if (!waitingForWorld) LogWarn("TimeDilation: waiting for valid viewport world");
            waitingForWorld = true;
            return false;
        }
        waitingForWorld = false;
        const uint64_t now = GetTickCount64();
        if (now < retryAt) return false;
        if (!binding.Resolve()) {
            LogWarn("TimeDilation: GameplayStatics binding rejected; retry pending");
            retryAt = now + (needsRestore ? 250 : 5000);
            return false;
        }
        // A disconnect/F8 can arrive while resolving the names. Cleanup may only write 1.
        if (rate > 1 && !ActionsAllowed()) return false;
        DilationParams set{world, rate, 0}, get{world, 0, 0};
        needsRestore = true; // Even a failed dispatch could already have changed the world.
        if (CallProcessEventRawSeh(binding.cdo, binding.setter, &set) != 1 ||
            CallProcessEventRawSeh(binding.cdo, binding.getter, &get) != 1 || get.value != rate) {
            LogFmt(2, "TimeDilation verification failed: requested %g, read %g; stopping", rate, get.value);
            retryAt = rate == 1 ? now + 250 : 0;
            return false;
        }
        if (rate != lastRate || rate == 1) LogFmt(0, "TimeDilation verified %gx", get.value);
        lastRate = rate;
        needsRestore = rate > 1;
        return true;
    }

    // The managed pump stops when the gate closes. No positive lease or managed callback
    // is needed for this one operation. A failed reset stays pending for the next tick.
    void RestoreIfStopped() {
        if (needsRestore && !ActionsAllowed()) Apply(1);
    }
};
DilationState g_dilation;
