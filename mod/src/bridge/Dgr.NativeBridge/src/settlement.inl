// GameThread only. Verify the generated class, its native owner and the actual
// BindWidget property. A tutorial may also own HelpNav and a result may own Back.
struct InfoDialog {
    const char *widget, *parent, *button;
    int32_t ok, fade, elapsed, accepted, blocked;
    decltype(ShippingProfile::TutorialConfirm) ShippingProfile::*confirm;
};
constexpr InfoDialog kInfoDialogs[] = {
    {"WB_LevelUpOk_C", "BCS_TutorialDialogWidget", "WB_TutorialDialogButton_C",
        0x5B8, 0x6B0, 0x6D8, 0x6DC, 0, &ShippingProfile::TutorialConfirm},
    {"WB_TutorialDialog_C", "BCS_TutorialDialogWidget", "WB_TutorialDialogButton_C",
        0x5B8, 0x6B0, 0x6D8, 0x6DC, 0, &ShippingProfile::TutorialConfirm},
    {"WB_MainGame_FamTrickHelpDialog_C", "BCS_FamTrickHelpDialogWidget", "WB_TutorialDialogButton_C",
        0x578, 0x580, 0x594, 0x598, 0, &ShippingProfile::FamTrickHelpConfirm},
    {"WB_ItemGet_C", "BCS_ItemGetWidget", "WB_UINavButton_Text_C",
        0x570, 0x598, 0x5B8, 0x5A9, 0, &ShippingProfile::ItemGetConfirm},
    {"WB_SoulResult_C", "BCS_SoulResultWidget", "WB_UINavButton_Text_C",
        0x5B0, 0, 0, 0x629, 0, &ShippingProfile::SoulResultConfirm},
    {"WB_SoulTrickHelpDialog_C", "BCS_SoulTrickHelpDialogWidget", "WB_UINavButton_Text_C",
        0x578, 0x5E8, 0x5F4, 0x5F8, 0, &ShippingProfile::SoulTrickHelpConfirm},
    {"WB_SoulTrickResult_C", "BCS_SoulTrickResultWidget", "WB_UINavButton_Text_C",
        0x6D0, 0x6E0, 0x6E4, 0x6E8, 0x698, &ShippingProfile::SoulTrickResultConfirm},
};

const InfoDialog* FindInfoDialog(uint64_t widget) {
    uint64_t cls;
    if (!widget || !Rd(widget + kOffUObjectClassPrivate, cls)) return nullptr;
    for (const auto& dialog : kInfoDialogs)
        if (ObjectNamed(cls, dialog.widget)) return &dialog;
    return nullptr;
}

int32_t ConfirmInfoDialog(const InfoDialog& dialog, uint64_t nav, uint64_t widget, uint64_t button) {
    if (!IsOnGameThread() || !ActionsAllowed()) return -10;
    uint64_t active, sub, bound;
    uint32_t flags;
    if (!IsUObjectSubclassOfAsciiSeh(nav, "UINavPCComponent") ||
        !Rd(nav + 0xC0, active) || active != widget || !Rd(nav + 0xC8, sub) || (sub && sub != widget) ||
        FindInfoDialog(widget) != &dialog || !IsUObjectSubclassOfAsciiSeh(widget, dialog.parent) ||
        !Rd(widget + 8, flags) || (flags & 0x10) ||
        FindPropertyOffsetSeh(widget, 0, "OkButton") != dialog.ok ||
        !Rd(widget + dialog.ok, bound) || !button || bound != button ||
        !IsUObjectSubclassOfAsciiSeh(button, dialog.button) ||
        !IsUObjectSubclassOfAsciiSeh(button, "UINavComponent") ||
        !Rd(button + 8, flags) || (flags & 0x10)) return -1;
    uint8_t accepted, blocked;
    if (!Rd(widget + dialog.accepted, accepted)) return -2;
    if (accepted) return -3;
    if (dialog.blocked && (!Rd(widget + dialog.blocked, blocked) || blocked)) return -5;
    if (dialog.fade) {
        float duration, elapsed;
        if (!Rd(widget + dialog.fade, duration) || !Rd(widget + dialog.elapsed, elapsed)) return -2;
        if (!(duration <= 0 || elapsed >= duration)) return -4;
    }
    // Leave ItemGet's real-time guard and SoulResult's animation guard inside Confirm.
    // Dispatch is not an acknowledgement. Do not touch a possibly destroyed widget.
    if (!ActionsAllowed()) return -10;
    return WithSeh<int32_t>([&]() -> int32_t {
        auto confirm = reinterpret_cast<void(__fastcall*)(uint64_t)>(g_moduleBase + (g_profile->*dialog.confirm));
        confirm(widget);
        return 1;
    }, -99);
}

// The Interacted UFunction on BP_InteractObjectReward_C is a Blueprint override.
// The native vtable slot only implements its Super call. Never use Super as a fallback.
uint64_t FindRewardInteracted(uint64_t cls) {
    uint64_t child = 0;
    if (!ObjectNamed(cls, "BP_InteractObjectReward_C") || !Rd(cls + 0x48, child)) return 0;
    for (int i = 0; child && i < 256; ++i) {
        if (!IsValidUObjectSeh(child)) return 0;
        if (ObjectNamed(child, "Interacted")) {
            uint64_t owner;
            uint32_t flags;
            uint16_t params;
            int32_t codeSize;
            if (IsUObjectSubclassOfAsciiSeh(child, "Function") &&
                Rd(child + 0x20, owner) && owner == cls &&
                Rd(child + 0xB0, flags) && (flags & 0xC00) == 0x800 && // Event, not Native
                Rd(child + 0xB6, params) && params == 0 &&
                Rd(child + 0x68, codeSize) && codeSize > 0) return child;
            return 0;
        }
        if (!Rd(child + 0x28, child)) return 0;
    }
    return 0;
}

int32_t CallInteractSearchSpotSeh(uint64_t search, uint8_t spot) {
    if (!IsOnGameThread() || !ActionsAllowed()) return -10;
    uint8_t eventScene;
    uint64_t current;
    if (!spot || !IsUObjectSubclassOfAsciiSeh(search, "BCS_SearchModeSubsystem") ||
        !Rd(search + 0xC0, current) || current || !Rd(search + 0xC8, eventScene) || eventScene) return -1;
    return WithSeh<int32_t>([&]() -> int32_t {
        auto find = reinterpret_cast<uint64_t(__fastcall*)(uint64_t, uint8_t)>(g_moduleBase + g_profile->SearchFindInteractObject);
        auto accept = reinterpret_cast<uint8_t(__fastcall*)(uint64_t)>(g_moduleBase + g_profile->InteractCanAcceptInput);
        uint64_t obj = find(search, spot), level, world, cls, vt, fn;
        uint32_t flags;
        uint8_t id;
        if (!IsUObjectSubclassOfAsciiSeh(obj, "BCS_InteractObject") ||
            !Rd(obj + 8, flags) || (flags & 0x10) || !Rd(obj + 0x2A8, id) || id != spot ||
            !Rd(obj + 0x20, level) || !IsUObjectSubclassOfAsciiSeh(level, "Level") ||
            !Rd(level + 0xC8, world) || !world || world != g_lastWorld.load(std::memory_order_acquire) ||
            !Rd(obj + kOffUObjectClassPrivate, cls) || !Rd(obj, vt)) return -2;
        if (!accept(obj)) return -3;
        if (spot == 2 || spot == 26) {
            // The game's own targeting checks the player's side of the door
            // and approach direction (4DCD549/4DC94A0). Registration alone
            // does not grant focus. Never substitute another reward or rabbit.
            uint8_t won, inside, front, side, focused, immediate, spends;
            int32_t cost, length;
            if (!ObjectNamed(cls, "BP_InteractObjectReward_C") ||
                !Rd(search + 0x70, won) || won != 1 ||
                !Rd(search + 0x210, inside) || inside != (spot == 26 ? 1 : 0) ||
                !Rd(obj + 0x2E0, front) || front != 1 || !Rd(obj + 0x2E8, side) || side != inside ||
                !Rd(obj + 0x2E9, focused) || focused != 1 ||
                !Rd(obj + 0x370, immediate) || immediate != 1 || !Rd(obj + 0x371, spends) || spends ||
                !Rd(obj + 0x380, length) || length != 1 || !Rd(obj + 0x398, cost) || cost) return -12;
        }
        if (ObjectNamed(cls, "BP_InteractObject_Rabbit_C")) {
            // Rabbit has no Blueprint override. Its native override validates the active weak slot.
            if (!Rd(vt + kVtableOffInteractInteracted, fn) || fn != g_moduleBase + g_profile->RabbitInteracted) return -4;
            if (!ActionsAllowed()) return -10;
            reinterpret_cast<void(__fastcall*)(uint64_t)>(fn)(obj);
            return 2;
        }
        int32_t remaining, count;
        uint64_t effects;
        if (!IsUObjectSubclassOfAsciiSeh(obj, "BCS_InteractObjectReward") ||
            !Rd(vt + kVtableOffProcessEvent, fn) || fn != g_moduleBase + g_profile->ActorProcessEvent) return -5;
        if (!Rd(search + 0x78, remaining) || remaining <= 0) return -6;
        if (!Rd(obj + 0x378, effects) || !effects || !Rd(obj + 0x380, count) || count < 1 || count > 32) return -7;
        uint8_t immediate;
        if ((spot == 13 || spot == 15) && (!Rd(obj + 0x370, immediate) || !immediate)) return -8;
        // DoorToBar is specifically the defeat route. Keep CanAccept, the search
        // count and the actual Blueprint event (including its TripDeath check).
        uint8_t won;
        if (spot == 15 && (!Rd(search + 0x70, won) || won)) return -11;
        const uint64_t event = FindRewardInteracted(cls);
        if (!event) return -9;
        if (!ActionsAllowed()) return -10;
        // Kismet performs CanInteract, calls Super, sets CurrentInteractingObject and
        // either shows the offer or activates the assigned effects (Fam talk on 13).
        reinterpret_cast<void(__fastcall*)(uint64_t,uint64_t,void*)>(fn)(obj, event, nullptr);
        return 1;
    }, -99);
}
