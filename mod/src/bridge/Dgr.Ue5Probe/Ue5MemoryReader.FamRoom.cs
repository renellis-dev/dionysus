using System;
using System.Linq;

namespace Dgr.Ue5Probe;

// Game-thread evidence only. No save handles, menu pointers or raw history on the wire.
internal sealed record FamRoomEvidence(
    ulong Save, ulong NormalSave, bool PlayerInside, bool FamInside, bool Morning,
    int? Nights, bool? HasTip, bool SafeHistory, ulong Door, bool Focused, bool MenuBound)
{
    internal RoomMotion? Motion { get; init; }
}

// Only public pose and target coordinates. Never serialize the parent evidence.
internal sealed record RoomPose(double X, double Y, double Z, double Yaw, double Pitch,
    double Speed, double Vx, double Vy, double Vz, double WalkSpeed);
internal sealed record RoomDoorPose(double X, double Y, double Z, double Yaw);
internal sealed record RoomMotion(RoomPose Pose, RoomDoorPose Door);
internal sealed record RoomWalk(int GameLevel, int Round, int Spot, string Phase, RoomMotion Motion);

public sealed partial class Ue5MemoryReader
{
    internal bool NativeRoomWalk { get; set; }

    private RoomMotion? ReadRoomMotion(NativeActionHandles h, ulong actor)
    {
        // Use world-space components. UE5.8 stores the rotation quaternion at
        // +1F0 and the double-precision translation at +210 (4DC94A0).
        byte[]? Transform(ulong obj)
        {
            ulong root = ReadUInt64(obj + (ulong)_off.ActorRootComponentOffset);
            return IsLiveNonGarbageUObject(root) && IsObjectSubclassOf(root, "SceneComponent")
                ? ReadBytes(root + 0x1F0, 56) : null;
        }
        static double Degrees(double value) => Math.IEEERemainder(value, 360);
        static double D(byte[] raw, int i) => BitConverter.ToDouble(raw, 8*i);
        ulong pawn = h.PlayerActorPtr;
        ulong pc = ReadUInt64(h.UINavPcPtr + (ulong)_off.UINavPcOffset);
        if (!IsLiveNonGarbageUObject(pc) || !IsObjectSubclassOf(pc, "BCS_PlayerController") ||
            !IsLiveNonGarbageUObject(pawn) || ReadClassName(pawn) != "BP_Player_Search_C" ||
            ReadUInt64(pc + (ulong)_off.ControllerCharacterOffset) != pawn ||
            !IsLiveNonGarbageUObject(_cachedScripts) || ReadOptionalInt32(_cachedScripts + 0x58) != 0 ||
            Transform(pawn) is not { } player || Transform(actor) is not { } door) return null;
        int moveField = FindPropertyOffsetByName(pawn, "CharacterMovement");
        int lookField = FindPropertyOffsetByName(pc, "ControlRotation");
        if (moveField <= 0 || lookField <= 0) return null;
        ulong movement = ReadUInt64(pawn + (ulong)moveField);
        if (!IsLiveNonGarbageUObject(movement) || !IsObjectSubclassOf(movement, "CharacterMovementComponent"))
            return null;
        int velocityField = FindPropertyOffsetByName(movement, "Velocity");
        int speedField = FindPropertyOffsetByName(movement, "MaxWalkSpeed");
        int modeField = FindPropertyOffsetByName(movement, "MovementMode");
        if (velocityField <= 0 || speedField <= 0 || modeField <= 0 ||
            ReadBytes(movement + (ulong)modeField, 1) is not [1 or 2] ||
            ReadBytes(movement + (ulong)velocityField, 24) is not { } velocity ||
            ReadBytes(movement + (ulong)speedField, 4) is not { } speed ||
            ReadBytes(pc + (ulong)lookField, 24) is not { } look) return null;
        double x = D(door,0), y = D(door,1), z = D(door,2), w = D(door,3);
        double yaw = Math.Atan2(2*(w*z + x*y), 1 - 2*(y*y + z*z))*180/Math.PI;
        double vx = D(velocity,0), vy = D(velocity,1), vz = D(velocity,2);
        double max = BitConverter.ToSingle(speed), magnitude = Math.Sqrt(vx*vx+vy*vy+vz*vz);
        var target = new RoomDoorPose(D(door,4), D(door,5), D(door,6), yaw);
        var pose = new RoomPose(D(player,4), D(player,5), D(player,6),
            Degrees(D(look,1)), Degrees(D(look,0)), magnitude, vx, vy, vz, max);
        if (!(Math.Abs(x*x + y*y + z*z + w*w - 1) < 0.001 &&
            max is >= 1 and <= 1000 && magnitude <= 1500 && Math.Abs(pose.Pitch) <= 90 &&
            double.IsFinite(pose.Yaw) && Math.Abs(pose.X) < 5000 && Math.Abs(pose.Y) < 5000 &&
            Math.Abs(pose.Z) < 500 && Math.Abs(target.X) < 5000 && Math.Abs(target.Y) < 5000 &&
            Math.Abs(target.Z) < 500)) return null;
        return new(pose, target);
    }

    // 4D914E0 -> 4E0C520. Search+211 is FamRoomDocumentsRead.
    private bool ReadFamInRoom(ulong save) =>
        _cachedProgress != 0 && ReadBytes(_cachedProgress + (ulong)_off.ProgressFamInRoomOffset, 1) is [var live]
            ? live == 1 : save != 0 && ReadByte(save + (ulong)_off.SaveFamInRoomOffset) == 1;

    // A malformed or unreadable list must never turn into an empty history.
    private byte[]? RoomArray(ulong address, int stride, int limit)
    {
        if (ReadBytes(address, 16) is not { } header) return null;
        ulong data = BitConverter.ToUInt64(header);
        int count = BitConverter.ToInt32(header, 8), capacity = BitConverter.ToInt32(header, 12);
        if (count < 0 || count > limit || count > capacity || capacity > 65536 ||
            (capacity > 0 && !IsLikelyUserPtr(data))) return null;
        return count == 0 ? [] : ReadBytes(data, count * stride);
    }

    private bool? HasRoomTip(ulong save)
    {
        if (RoomArray(save + (ulong)_off.SaveAcquiredTipIdsOffset, 8, 64) is not { } names) return null;
        for (int i = 0; i < names.Length; i += 8)
        {
            string name = FormatFName(BitConverter.ToUInt32(names, i), BitConverter.ToInt32(names, i + 4));
            if (string.IsNullOrWhiteSpace(name) || name == "None") return null;
            if (name.Equals("LustSoul", StringComparison.OrdinalIgnoreCase)) return true;
        }
        return false;
    }

    private bool NoOvernightEnding(ulong save)
    {
        if (RoomArray(save + (ulong)_off.SaveAchievedEndingIdsOffset, 4, 32) is not { } ids) return false;
        for (int i = 0; i < ids.Length; i += 4)
            if (BitConverter.ToInt32(ids, i) is <= 0 or 2 or > 11) return false;
        return true;
    }

    private (ulong Actor, bool Focused) RoomDoor(bool inside)
    {
        int spot = inside ? 26 : 2;
        string script = inside ? "CS_Search_FamRoomExit" : "CS_Search_FamRoomDoor";
        var actors = ReadPointerTArray(_cachedSearch + (ulong)_off.SearchInteractObjectsOffset, 64);
        ulong door = 0;
        foreach (ulong p in actors)
        {
            if (!IsLikelyUserPtr(p) || ReadByte(p + (ulong)_off.InteractObjectSpotIdOffset) != spot) continue;
            if (door != 0 || !IsLiveNonGarbageUObject(p) || ReadClassName(p) != "BP_InteractObjectReward_C" ||
                ReadBytes(p + 0x2E0, 1) is not [1] || ReadBytes(p + 0x2E8, 1) is not [var side] ||
                side != (inside ? 1 : 0) || ReadBytes(p + 0x370, 2) is not [1, 0] ||
                ReadOptionalInt32(p + 0x398) != 0) return default;
            // 4E13940 creates one RunChobiScript effect, copying the soft path
            // from the point asset. A soul, rabbit, or changed script is not a door.
            var effects = ReadPointerTArray(p + (ulong)_off.InteractObjectRewardEffectsOffset, 8);
            if (effects is not [var effect] || !IsLiveNonGarbageUObject(effect) ||
                ReadClassName(effect) != "BCS_RewardEffect_RunChobiScript" ||
                ReadFNameString(effect + 0x68) != "/Game/Bacchus/EventScript/Search/FamRoom/" + script ||
                ReadFNameString(effect + 0x70) != script) return default;
            door = p;
        }
        if (door == 0 || ReadBytes(door + 0x2E9, 1) is not [var focused] || focused > 1) return default;
        return (door, focused == 1);
    }

    private FamRoomEvidence? ReadFamRoom(LiveSnapshot snap)
    {
        if (!TableH3 || _cachedSearch == 0 || _cachedProgress == 0 ||
            snap is not { InMatch:false, Phase:"bar_exploration", Exploration.IsWinSearch:true,
                NativeHandles: {SearchPlayerPossessed:true} h } ||
            ReadBytes(_cachedSearch + (ulong)_off.SearchPlayerInFamRoomOffset, 1) is not [var inside] || inside > 1 ||
            ReadBytes(_cachedProgress + (ulong)_off.ProgressFamInRoomOffset, 2) is not [var fam, var morning] ||
            fam > 1 || morning > 1 || ReadBytes(_cachedProgress + (ulong)_off.ProgressIsChallengeSaveFlagOffset, 1) is not [0])
            return null;

        if (snap.GameLevel < 3 && inside == 0 && fam == 0 && morning == 0) return null;
        var (door, focus) = fam == 1 || inside == 1 ? RoomDoor(inside == 1) : default;
        bool bound = h.ChoiceButtonCompPtrs is { Count: 2 or 3 } buttons &&
            IsLiveNonGarbageUObject(h.TopUINavWidgetPtr) && ReadClassName(h.TopUINavWidgetPtr) == "WB_ChoiseSimple_C" &&
            buttons.Distinct().Count() == buttons.Count && buttons.All(p => IsLiveNonGarbageUObject(p) &&
                ReadClassName(p) == "WB_ChoiseSimpleButton_C" && IsObjectSubclassOf(p, "UINavComponent") &&
                IsRuleChangeEnabled(p));

        ulong save = ReadUInt64(_cachedProgress + (ulong)_off.ProgressSaveDataOffset);
        ulong normal = 0;
        bool? tip = null;
        int? nights = null;
        bool safe = false;
        // 4E0BDB0 uses the normal save, falling back to the active non-challenge
        // save only when +3E0 was actually read as zero.
        if (IsLiveNonGarbageUObject(save) && IsObjectSubclassOf(save, "BCS_SaveGame") &&
            ReadBytes(_cachedProgress + (ulong)_off.ProgressNormalSaveDataOffset, 8) is { } normalBytes)
        {
            normal = BitConverter.ToUInt64(normalBytes);
            if (normal == 0) normal = save;
            if (IsLiveNonGarbageUObject(normal) && IsObjectSubclassOf(normal, "BCS_SaveGame"))
            {
                tip = HasRoomTip(normal);
                int? live = ReadOptionalInt32(_cachedProgress + 0x260);
                if (live is >= 0 and <= 2 && live == ReadOptionalInt32(save + (ulong)_off.SaveOneNightCountOffset))
                    nights = live;
                ulong rule = ReadUInt64(_cachedProgress + (ulong)_off.ProgressMainGameRuleOffset);
                safe = tip != null && nights != null && IsLiveNonGarbageUObject(rule) &&
                    IsObjectSubclassOf(rule, "BCS_MainGameRuleDataAsset") && ReadOptionalInt32(rule + 0x2B4) == 3 &&
                    ReadBytes(save + (ulong)_off.SaveFamInRoomOffset, 2) is [var savedFam, var savedMorning] &&
                    savedFam == fam && savedMorning == morning && NoOvernightEnding(normal) &&
                    RoomArray(save + 0x168, 4, 32) is {Length:0};
            }
        }
        return new(save, normal, inside == 1, fam == 1, morning == 1, nights, tip, safe, door, focus, bound)
        {
            Motion = NativeRoomWalk && door != 0 && !focus ? ReadRoomMotion(h, door) : null
        };
    }
}
