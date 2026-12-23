// One owner-bound UI action. No browser-facing pointer or raw ProcessEvent.
// RequestSkip is the same action reached from the movie's click & keyboard
// listeners. A different SkipButton with InputMode=Back cancels the trick!
int32_t RequestBattleMovieSkip(uint64_t owner) {
    if (!IsOnGameThread() || !ActionsAllowed()) return -10;
    uint32_t flags;
    uint64_t cls, button, tree, parent, delegates;
    int32_t count;
    uint8_t mode, available, pressed, live, registered, done;
    if (!IsUObjectSubclassOfAsciiSeh(owner, "BCS_RunSkillWidget") ||
        !Rd(owner + 8, flags) || (flags & 0x10) ||
        !Rd(owner + kOffUObjectClassPrivate, cls) || !ObjectNamed(cls, "WB_MainGame_RunSkill_C") ||
        FindPropertyOffsetSeh(owner, 0, "SkipButton") != 0x348 ||
        !Rd(owner + 0x348, button) || !button || !Rd(owner + 0x490, done) || done) return -21;
    if (!IsUObjectSubclassOfAsciiSeh(button, "BCS_SkipButton") ||
        !Rd(button + 8, flags) || (flags & 0x10) ||
        !Rd(button + kOffUObjectClassPrivate, cls) || !ObjectNamed(cls, "WB_Common_SkipButton_C") ||
        !Rd(button + 0x20, tree) || !IsUObjectSubclassOfAsciiSeh(tree, "WidgetTree") ||
        !Rd(tree + 0x20, parent) || parent != owner ||
        FindPropertyOffsetSeh(button, 0, "InputMode") != 0x328 ||
        !Rd(button + 0x328, mode) || mode != 0) return -22;
    if (!Rd(button + 0x330, delegates) || !delegates ||
        !Rd(button + 0x338, count) || count != 1 ||
        !Rd(button + 0x710, available) || available != 1 ||
        !Rd(button + 0x712, pressed) || pressed ||
        !Rd(button + 0x713, live) || live != 1 ||
        !Rd(button + 0x714, registered) || registered != 1) return -23;
    // Repeat the visible-widget test at dispatch, even after the solver's
    // foreground/modal checks. Do not change the focus/pressed flags by hand.
    for (uint64_t p : {owner, button}) {
        const int off = FindPropertyOffsetSeh(p, 0, "Visibility");
        uint8_t v;
        if (off <= 0 || off >= 0x328 || !Rd(p + off, v) || !(v == 0 || v == 4)) return -24;
    }
    return WithSeh<int32_t>([&]() -> int32_t {
        if (!ActionsAllowed()) return -10;
        auto request = reinterpret_cast<uint8_t(__fastcall*)(uint64_t,uint64_t)>(
            g_moduleBase + g_profile->BattleButtonRequestSkip);
        return request(button, 0 /* NAME_None */) ? 1 : 0;
    }, -99);
}
