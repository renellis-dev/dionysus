#pragma once
#include <cstdint>

// Generated offline by tests/shipping.py --generate for the SHA-pinned Shipping image.
namespace dgr_native {
struct ShippingProfile {
    const char* version;
    uint32_t timeDateStamp, imageSize, checksum;
    uint32_t ActorProcessEvent                    = 0x02407460;
    uint32_t ActorSelFindRegistered               = 0x04E21970;
    uint32_t ActorSelIsActorBlocked               = 0x04E27150;
    uint32_t ActorSelIsBlockedByLock1             = 0x04DE52F0;
    uint32_t ActorSelIsBlockedByLock2             = 0x04DE5330;
    uint32_t BattleButtonRequestSkip              = 0x04E5B990;
    uint32_t ComicSkipRequestSkip                 = 0x04D56180;
    uint32_t DialogueCompleteReveal               = 0x04DE3660;
    uint32_t DialogueIsWaiting                    = 0x04DE3110;
    uint32_t DialogueNext                         = 0x04D8F810;
    uint32_t FamTrickHelpConfirm                  = 0x04E66730;
    uint32_t GEngine                              = 0x089A1348;
    uint32_t GNamePool                            = 0x0884DB00;
    uint32_t GUObjectArrayNumElements             = 0x0891BB08;
    uint32_t GUObjectArrayObjects                 = 0x0891BB00;
    uint32_t GameViewportClientTick               = 0x028A0630;
    uint32_t GameplayEffectContextHandleVtbl      = 0x076A4FB0;
    uint32_t GameplayEventDataDtor                = 0x04863FD0;
    uint32_t GetAscFromActor                      = 0x048DB090;
    uint32_t HandCardsConfirmDiscard              = 0x04E6C610;
    uint32_t HandCardsHandleDiscardCardSelected   = 0x04E6E270;
    uint32_t InteractCanAcceptInput               = 0x04DC8D20;
    uint32_t ItemGetConfirm                       = 0x04D9A880;
    uint32_t LeftMouseButtonKey                   = 0x0891CB70;
    uint32_t ProcessEvent                         = 0x014CF160;
    uint32_t ProcessMulticastDelegate             = 0x02302EB0;
    uint32_t RabbitInteracted                     = 0x04DCB370;
    uint32_t SearchFindInteractObject             = 0x04E19A50;
    uint32_t SoulResultConfirm                    = 0x04E7EF20;
    uint32_t SoulTrickHelpConfirm                 = 0x04E80010;
    uint32_t SoulTrickResultConfirm               = 0x04E81160;
    uint32_t TagBacchusInputNext                  = 0x08B00800;
    uint32_t TextIsEmpty                          = 0x01205D30;
    uint32_t TextPropertyDestroy                  = 0x013D2250;
    uint32_t TextPropertyInit                     = 0x013D8750;
    uint32_t TutorialConfirm                      = 0x04D9B220;
    uint32_t UINavCompBroadcastDelegate           = 0x04C98020;
    uint32_t UINavCompOnNavigatedTo               = 0x04C8BF90;
    uint32_t UINavPcIsWidgetActive                = 0x04CAFCF0;
    uint32_t UINavPcSimulateReturn                = 0x04CB31B0;
    uint32_t UINavWidgetOnStartSelect             = 0x04C8C2F0;
    uint32_t UINavWidgetOnStopSelect              = 0x04C8C370;
    uint32_t UINavWidgetSetHoveredComp            = 0x04CBC8F0;
};

inline constexpr ShippingProfile kShippingProfiles[] = {
    { "1.0.2.3104", 0x8ED99CFF, 0x093DE000, 0x090704A4 }
};

constexpr const ShippingProfile* FindShippingProfile(uint32_t stamp, uint32_t size, uint32_t checksum) {
    for (const auto& p : kShippingProfiles)
        if (p.timeDateStamp == stamp && p.imageSize == size && p.checksum == checksum) return &p;
    return nullptr;
}
} // namespace dgr_native
