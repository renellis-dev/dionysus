// Only the bound duel control on a fully active hand panel is eligible.
// A stale hand pointer behind a dialog, or the same widget in discard mode,
// must never be used to advance a line.
uint64_t ReadDuelButton(uint64_t nav, uint64_t active, uint64_t sub) {
    uint64_t cls, button;
    uint32_t flags;
    uint8_t discard, cooldown;
    if (!active || (sub && sub != active) ||
        !Rd(nav + 0xE3, cooldown) || cooldown ||
        !IsUObjectSubclassOfAsciiSeh(active, "BCS_HandCardsWidget") ||
        !Rd(active + 8, flags) || (flags & 0x10) ||
        !Rd(active + kOffUObjectClassPrivate, cls) || !ObjectNamed(cls, "WB_MainGame_BeforeStart_V2_C") ||
        !Rd(active + kOffHandCardsDiscardMode, discard) || discard) return 0;
    const int32_t off = FindPropertyOffsetSeh(active, 0, "WB_ChoiseHandItem_Right");
    if (off <= 0 || !Rd(active + off, button) || !button ||
        !IsUObjectSubclassOfAsciiSeh(button, "UINavComponent") ||
        !Rd(button + 8, flags) || (flags & 0x10) ||
        !Rd(button + kOffUObjectClassPrivate, cls) || !ObjectNamed(cls, "WB_ChoiseHandItem_Right_C")) return 0;
    return button;
}

// WB_ChoiseHandItem_Right.OnNavigatedTo waits one frame before setting
// Focused (PC 653 -> 36). OnPressed rejects a click before then (PC 1114).
// Re-read the real FBoolProperty and UINav selection on each pass. Never
// set the game's Focused flag or claim a focus-only call was an action.
int32_t CallDuelButton(uint64_t nav, uint64_t widget, uint64_t button) {
    if (!IsOnGameThread() || !ActionsAllowed()) return -10;
    uint64_t active, sub, current, field = 0;
    if (!IsUObjectSubclassOfAsciiSeh(nav, "UINavPCComponent") ||
        !Rd(nav + 0xC0, active) || !widget || active != widget ||
        !Rd(nav + 0xC8, sub) || !button || ReadDuelButton(nav, active, sub) != button ||
        !Rd(widget + kOffUINavWidgetCurrentComp, current)) return -1;
    const int32_t off = FindPropertyOffsetSeh(button, 0, "Focused", &field);
    uint8_t byteOffset, mask, value;
    if (off <= 0 || !field || !Rd(field + 0x71, byteOffset) || byteOffset > 7 ||
        !Rd(field + 0x73, mask) || !mask || !Rd(button + off + byteOffset, value)) return -2;
    const bool focusOnly = current != button || !(value & mask);
    if (!ActionsAllowed()) return -10;
    return WithSeh<int32_t>([&]() -> int32_t {
        return ClickResolvedUINavComponentSeh(widget, button, focusOnly);
    }, -99);
}

// Game-thread only. Chobi dialogue listens to GameplayMessageSubsystem, whereas
// the coin task uses ASC gameplay events. Do not emit both for a single line.
int32_t CallDialogueNext(uint64_t dialogue, int32_t request, uint64_t nav) {
    if (!IsOnGameThread() || !ActionsAllowed()) return -10;
    int32_t current;
    uint8_t visible;
    uint32_t flags;
    if (request <= 0 || !IsUObjectSubclassOfAsciiSeh(dialogue, "BCS_DialogueSubsystem") ||
        !Rd(dialogue + 8, flags) || (flags & 0x10) ||
        !Rd(dialogue + 0x199, visible) ||
        !Rd(dialogue + 0x19C, current) || current != request) return -1;

    uint64_t active, sub, pc, level, world;
    if (!IsUObjectSubclassOfAsciiSeh(nav, "UINavPCComponent") ||
        !Rd(nav + 0xC0, active) || !Rd(nav + 0xC8, sub)) return -2;
    const bool hand = active || sub;
    if (hand && (!visible || !ReadDuelButton(nav, active, sub))) return -2;
    if (!Rd(nav + 0xE8, pc) || !IsUObjectSubclassOfAsciiSeh(pc, "BCS_PlayerController") ||
        !Rd(pc + 8, flags) || (flags & 0x10) ||
        !Rd(pc + 0x20, level) || !IsUObjectSubclassOfAsciiSeh(level, "Level") ||
        !Rd(level + 0xC8, world) || !world || world != g_lastWorld.load(std::memory_order_acquire)) return -3;

    // The game's own Next delegate takes a pointer to a weak player controller.
    // Use its existing serial only. Never allocate a serial or keep this across ticks.
    struct WeakController { int32_t index, serial; } weak{};
    uint64_t chunks, chunk, obj;
    int32_t count;
    if (!Rd(pc + kOffUObjectInternalIndex, weak.index) || weak.index < 0 ||
        !Rd(g_moduleBase + g_profile->GUObjectArrayNumElements, count) || weak.index >= count ||
        !Rd(g_moduleBase + g_profile->GUObjectArrayObjects, chunks) ||
        !Rd(chunks + (weak.index / kGUObjectChunkSize) * 8ULL, chunk)) return -4;
    const auto item = chunk + (weak.index % kGUObjectChunkSize) * kOffFUObjectItemSize;
    if (!Rd(item + 8, obj) || obj != pc || !Rd(item + 0x10, weak.serial) || weak.serial == 0) return -4;

    // END09/10 also bind Input.Next without a visible text box. Only
    // accept that case for a single live WaitNext listener, never a GA.
    // In a stalled hand require a single real Chobi dialogue listener.
    // No generic Input.Next, choices, combat abilities or hidden commands.
    if (!visible || hand) {
        uint64_t entries, owner;
        int32_t num, freeCount;
        WeakController listener{};
        if (!Rd(dialogue + 0xC8, entries) || !entries ||
            !Rd(dialogue + 0xD0, num) || num != 1 ||
            !Rd(dialogue + 0xFC, freeCount) || freeCount != 0 ||
            !Rd(entries, listener) || !listener.serial || listener.index < 0 || listener.index >= count ||
            !Rd(chunks + (listener.index / kGUObjectChunkSize) * 8ULL, chunk) || !chunk) return -6;
        auto entry = chunk + (listener.index % kGUObjectChunkSize) * kOffFUObjectItemSize;
        int32_t serial;
        if (!Rd(entry + 8, owner) || !owner || !Rd(entry + 16, serial) || listener.serial != serial ||
            !IsUObjectSubclassOfAsciiSeh(owner, hand ? "BCS_ChobiCommand_Dialogue" : "BCS_ChobiCommand_WaitNext")) return -6;
    }

    return WithSeh<int32_t>([&]() -> int32_t {
        auto waiting = reinterpret_cast<uint8_t(__fastcall*)(uint64_t)>(g_moduleBase + g_profile->DialogueIsWaiting);
        auto next = reinterpret_cast<void(__fastcall*)(const WeakController*)>(g_moduleBase + g_profile->DialogueNext);
        if (!waiting(dialogue)) return -5;
        if (!ActionsAllowed()) return -10;
        next(&weak);
        return 1; // Dispatch only. The next snapshot is the acknowledgement.
    }, -99);
}
