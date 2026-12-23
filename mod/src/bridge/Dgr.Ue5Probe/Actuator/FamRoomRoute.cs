using System;
using System.Linq;

namespace Dgr.Ue5Probe.Actuator;

public sealed partial class InProcessNativeSupervisor
{
    private const string OutsideScript = "CS_Search_FamRoomDoor";
    private const string ExitScript = "CS_Search_FamRoomExit";
    private enum RoomStep { Approach, DoorMenu, Entered, Recall, ExitMenu, Leaving }
    private sealed record RoomVisit(int Level, int Round, ulong Search, ulong Pawn, ulong Save, ulong NormalSave,
        bool First, RoomStep Step, DateTime Since, ulong Door = 0);
    private RoomVisit? _room;
    private (DateTime Start, DateTime Progress, RoomPose? Last)? _walk;
    private DateTime? _doorFocusSince;

    // Enable only while following a real, unoccupied door on the next sample.
    internal bool NeedsRoomPose => RoomRouteEnabled && _config.EnableRoomWalk &&
        _room is {Step:RoomStep.Approach or RoomStep.Entered} && _status == AutopilotStatusId.Running &&
        !_humanTakeoverPaused && !_config.AutopilotPaused;

    private bool RoomRouteEnabled => _config is
        { IsSolverAutopilotMode:true, TableH3:true, RouteH3:true, TargetEnding:"none" };

    // Only an unambiguous zero on both the live counter and its save mirror
    // is eligible. The counter wraps at three, so history is independent proof.
    private static bool CanVisit(LiveSnapshot s, FamRoomEvidence f) =>
        f is { SafeHistory:true, Save:>0, NormalSave:>0, Nights:0, HasTip:false,
            PlayerInside:false, FamInside:true, Morning:false } &&
        s is { GameLevel:3, Story:{ Challenge:false, Wins:>0, RunEndings.Length:0 },
            Progress:{ Challenge:false, Tip:false } p, Exploration:{ IsChallengeMode:false, IsWinSearch:true,
                FamInRoom:true, OneNightCount:0, OneNightEndingAchieved:false, LustSoulUnlocked:false,
                OwnsLustSoul1:false } } &&
        p.Wins == s.Story.Wins && !p.Souls.Any(x => x.Contains("Lust", StringComparison.OrdinalIgnoreCase)) &&
        // E110_01 #40 can also send Fam to her room. Wait for both returned
        // keys on the third win, in addition to the actual idle door state.
        (p.Wins != 3 || (BothKeys(p.Keys) && BothKeys(s.Story.Keys))) &&
        !p.Keys.Contains("KEY_GODDESS_FRAGMENT") && !s.Story.Keys.Contains("KEY_GODDESS_FRAGMENT");

    private static bool BothKeys(string[] keys) => keys.Contains("KEY_GOLD") && keys.Contains("KEY_SILVER");

    private static bool RoomIdle(LiveSnapshot s, NativeActionHandles h) =>
        s is { Story.Scripts.Length:0, UiFocus:{ DialogueWaitingForNext:false, ChoiceCount:0,
            ActiveWidgetClass:null, ActiveSubWidgetClass:null, HandChoiceSide:null } } &&
        h is { TopUINavWidgetPtr:0, IsSearchEventScene:false, CurrentInteractingObjectPtr:0,
            ChoiceButtonCompPtrs: null or { Count:0 } };

    // Called only after the existing idle-bar checks. Both room interactions
    // are local story choices. They are never offered as arbitrary host actions.
    private SupervisorTickOutput? StartFamRoom(AutopilotStatusId prev, LiveSnapshot s, NativeActionHandles h, DateTime now)
    {
        if (!RoomRouteEnabled || _pendingSpot != 0 || s.EndingPlan?.IsActive == true ||
            s.Exploration is not {IsWinSearch:true, IsChallengeMode:false} e ||
            s.Story is not {Challenge:false} st) return null;
        var f = st.Room;
        if (!e.FamInRoom && f is not {PlayerInside:true} and not {FamInside:true} and not {Morning:true}) return null;
        // A victory command can outlive the switch to the possessed search
        // pawn. Do not let the door state machine take ownership of its Next.
        if (!RoomIdle(s,h) || st.NextOwner!=0 || st.DirectorEvent || st.Registered.Length!=0)
        {
            _detailZh="等待胜后剧情结束再核实里屋";
            return BuildTickOutput(prev,false);
        }
        if (f == null || f.PlayerInside || f.Morning || !f.FamInside || !e.FamInRoom)
            return StopUnverified(prev, now, "里屋位置或过夜流程未核实，请检查当前探索场景");
        _room = new(s.GameLevel, s.Round, h.SearchModeSubsystemPtr, h.PlayerActorPtr, f.Save, f.NormalSave,
            CanVisit(s, f), RoomStep.Approach, now);
        _walk = null;
        _doorFocusSince = null;
        return HandleFamRoom(prev, s, h, now, false);
    }

    private bool RoomWaitNext(StoryFrame? scene) => _room is {Step:RoomStep.Entered, First:true} &&
        scene is {NextOwner:>0, Scripts:[{Asset:OutsideScript, Command:"BCS_ChobiCommand_WaitNext"} line]} &&
        scene.NextOwner == line.Ptr;

    // Both tutorials run inside the original outer-door interaction. The
    // first precedes MarkTipAcquired. The memo follows RecordOneNight and
    // the location change, so the current-side door is now the inner exit.
    private bool FirstVisitTutorial(LiveSnapshot s, NativeActionHandles h) =>
        RoomRouteEnabled && _room is {Step:RoomStep.Entered, First:true, Level:3, Door:>0} v &&
        s.Round == v.Round && s.EndingPlan?.IsActive != true && s.CurrentActor == "player" &&
        s.UiFocus is {ActiveWidgetClass:"WB_TutorialDialog_C", FocusedButtonText:"OK",
            DialogueWaitingForNext:false} && EmptyBarSelector(s,h) &&
        h is {InteractingSpotId:2, IsSearchEventScene:false, HandCardsWidgetPtr:0, DuelButtonCompPtr:0,
            HandCardsDiscardMode:false} && h.CurrentInteractingObjectPtr == v.Door &&
        (h.SearchModeSubsystemPtr, h.PlayerActorPtr) == (v.Search, v.Pawn) &&
        s.Exploration is {GameLevel:3, ActiveSoulChoice:null} &&
        s.Story is {Room:{ } f, NextOwner:0, DirectorEvent:false,
            Scripts:[{Asset:OutsideScript or "CS_EVENT_090_00", Command:"BCS_ChobiCommand_ShowTutorial",
                Instance:>0, Ptr:>0}]} &&
        (f.Save, f.NormalSave) == (v.Save, v.NormalSave) &&
        ((f.Door == v.Door && CanVisit(s,f)) ||
         (f.Door != v.Door && f is {Door:>0, SafeHistory:true, HasTip:true, PlayerInside:true,
            FamInside:false, Morning:true, Nights:1} &&
          s is {GameLevel:3, Story:{Wins:>0, RunEndings:[]}, Progress:{Challenge:false, Tip:true} p,
            Exploration:{IsWinSearch:true, FamInRoom:false, OneNightCount:1, LustSoulUnlocked:true,
                OneNightEndingAchieved:false}} && p.Wins==s.Story.Wins));

    private SupervisorTickOutput? HandleFamRoom(AutopilotStatusId prev, LiveSnapshot s, NativeActionHandles h,
        DateTime now, bool coinWindow)
    {
        if (_room is not { } visit)
        {
            if (RoomRouteEnabled && s.EndingPlan?.IsActive != true && s.UiFocus is {ChoiceCount:>0} ui &&
                (s.Story?.Has(OutsideScript) == true || s.Story?.Has(ExitScript) == true ||
                 ui.ChoiceTexts?.Any(x => x is "进入房间" or "继续留在这里") == true))
                return StopUnverified(prev, now, "里屋选项并非本次托管开启，暂停点击");
            return null;
        }
        var elapsed = (now - visit.Since).TotalSeconds;
        bool outer = visit.Step is RoomStep.Approach or RoomStep.DoorMenu or RoomStep.Recall;
        string name = visit.Step.ToString();
        _status = AutopilotStatusId.Running;
        _detailZh = $"核实里屋流程 {name}";
        SupervisorTickOutput Wait() => BuildTickOutput(prev, false);
        SupervisorTickOutput Stop(string why) => StopUnverified(prev, now, $"里屋 {name} {why}");
        if (!RoomRouteEnabled || s.EndingPlan?.IsActive == true || s.Round != visit.Round ||
            s.GameLevel != visit.Level || s.InMatch || s.Story?.Challenge == true ||
            h.SearchModeSubsystemPtr != visit.Search)
            return Stop("场景或授权已改变");
        if ((_walk is { } walk && (now - walk.Start).TotalSeconds >= 90) ||
            elapsed >= (visit.Step is RoomStep.Entered or RoomStep.Leaving ? 150 :
                visit.Step == RoomStep.Approach && _config.EnableRoomWalk ? 90 : 30))
            return Stop("超时，未见可验证的下一步");
        if (coinWindow || !s.ProcessFound || s.CurrentActor != "player" || s.IsDiscardMode ||
            h.HandCardsWidgetPtr != 0 || h.DuelButtonCompPtr != 0 || h.HandCardsDiscardMode ||
            h.ActiveSkillSelectGlassClass != null || IsInteractiveMainGameState(h) ||
            h.HandChoiceLeftCompPtr != 0 || h.HandChoiceRightCompPtr != 0 ||
            s.UiFocus is not { WaitingInputCooldown:false, IsDifficultySelectOpen:false,
                HandChoiceSide:null } ui2 || h.UINavPcPtr == 0 || !h.SearchPlayerPossessed ||
            (ui2.ActorSelectionEnabled && !EmptyBarSelector(s,h)) ||
            s.Story is not { Room:{ } room } scene || h.PlayerActorPtr != visit.Pawn ||
            s.Exploration is not { IsWinSearch:true, IsChallengeMode:false, ActiveSoulChoice:null } exp)
            return Wait();
        if ((room.Save, room.NormalSave) != (visit.Save, visit.NormalSave)) return Stop("存档身份已改变");
        if ((now - _lastActionUtc).TotalMilliseconds < MinNativeActionIntervalMs) return Wait();
        bool returning = visit.Step is RoomStep.ExitMenu or RoomStep.Leaving;
        string expected = returning ? ExitScript : OutsideScript;
        if (scene.Scripts.Any(x => x.Asset != expected && !(visit.Step == RoomStep.Entered &&
            x.Asset is "CS_EVENT_090_00" or "CS_Search_FamRoomMemo") &&
            !(visit.Step == RoomStep.Leaving && x.Asset == "CS_EVENT_090_01"))) return Wait();
        if (ui2.ChoiceCount != 0)
        {
            if (visit.Step is not (RoomStep.DoorMenu or RoomStep.ExitMenu)) return Wait();
            // ChoiceListWidget is also used for endings. Check the entire live
            // menu, wait command, owner and bound buttons before selecting.
            if (scene.Scripts is not [{Command:"BCS_ChobiCommand_WaitChoice", Ptr:>0, Instance:>0, ChoiceBound:true}] ||
                h.InteractingSpotId != (outer ? 2 : 26) || h.CurrentInteractingObjectPtr != visit.Door ||
                room.Door != visit.Door || !room.MenuBound || h.TopUINavWidgetPtr == 0 ||
                ui2 is not { ActiveWidgetClass:"WB_ChoiseSimple_C",
                    ActiveSubWidgetClass:null or "WB_ChoiseSimple_C", DialogueWaitingForNext:false,
                    ChoiceTexts:{ } labels } || labels.Count != ui2.ChoiceCount ||
                h.ChoiceButtonCompPtrs is not { } controls || controls.Count != labels.Count ||
                controls.Contains(0UL) || controls.Distinct().Count() != controls.Count)
                return Wait();
            if (outer ? labels is not ["准备好了","还没","进入房间"] : labels is not ["返回酒吧","继续留在这里"])
                return Stop("房门选项与脚本不符");
            if (outer ? room.PlayerInside || !room.FamInside || room.Morning :
                !room.PlayerInside || room.FamInside || !room.Morning || room.HasTip != true || room.Nights != 1)
                return Stop("房间或晨聊状态冲突");
            // If first-visit evidence has changed since approaching the door,
            // only the verified, non-overnight recall branch remains available.
            bool enter = outer && visit.First && CanVisit(s, room);
            int index = enter ? 2 : 0;
            if (!AutopilotGuardrails.CheckIrreversibleRedlines(s, _config, proposedActionId:$"choice:{index}").Allowed)
                return Stop("选项触发剧情护栏");
            _lastActionUtc = now;
            if (!_native.ClickUINavComponent(h.UINavPcPtr, h.TopUINavWidgetPtr, controls[index]))
                return Stop("选项未获原生接受");
            var next = !outer ? RoomStep.Leaving : enter ? RoomStep.Entered : RoomStep.Recall;
            _room = visit with {Step=next, Since=now, First=enter || !outer};
            _detailZh = $"visit:{(enter ? "enter" : outer ? "recall" : "return")} 「{labels[index]}」已派发，待回读";
            return BuildTickOutput(prev, false, _detailZh);
        }
        if (ui2.DialogueWaitingForNext)
        {
            if (scene.Scripts.Length != 1 || scene.NextOwner == 0 || scene.NextOwner != scene.Scripts[0].Ptr ||
                scene.Scripts[0].Command is not ("BCS_ChobiCommand_Dialogue" or "BCS_ChobiCommand_WaitNext"))
                return Wait();
            return AdvanceScript(prev, s, h, now, true);
        }
        if (!RoomIdle(s, h) || _lastInfo.Widget != 0 || scene.Registered.Length != 0 ||
            scene.NextOwner != 0 || scene.DirectorEvent) return Wait();
        // LevelAdvanced survives the first win of a new chapter (05:14:45
        // line 3892). Confirm the live win and chapter at the idle door.
        // A real chapter, pawn, save or round transition still revokes the visit.
        if (scene.LevelAdvanced && (scene.Wins <= 0 || s.Progress is not {Challenge:false} table ||
            table.Wins != scene.Wins || exp.GameLevel != visit.Level)) return Wait();
        if (visit.Step is RoomStep.Leaving or RoomStep.Recall)
        {
            if (room.PlayerInside || room.FamInside || room.Morning || exp.FamInRoom ||
                (visit.First && (room.HasTip != true || room.Nights != 1 || !room.SafeHistory))) return Wait();
            _native.Log(0, visit.First ? "[L6] visit verified first night, LustSoul and return to bar"
                : "[L6] recall verified return to bar without visit");
            _room = null;
            _idleBar = default; // ordinary H3 shop/13 owns the next stable frame
            return Wait();
        }
        if (visit.Step is RoomStep.DoorMenu or RoomStep.ExitMenu) return Wait();
        if (outer ? room.PlayerInside || !room.FamInside || room.Morning :
            !room.PlayerInside || room.FamInside || !room.Morning || room.HasTip != true || room.Nights != 1 ||
                !room.SafeHistory) return Wait();
        byte spot = (byte)(outer ? 2 : 26);
        if (!room.Focused || room.Door == 0 || h.ActiveSearchSpotIds?.Contains(spot) != true ||
            exp.RemainingSearchCount <= 0 || !exp.RadarEnabled)
        {
            _doorFocusSince = null;
            _detailZh = room.Door == 0 ? $"里屋 Spot {spot} 未核实门对象、方位、费用或脚本" :
                !room.Focused && _config.EnableRoomWalk && room.Motion == null ? $"里屋 Spot {spot} 未取得行走姿态" :
                $"等待里屋 Spot {spot} 在正确一侧获得游戏焦点";
            _walk ??= (now, now, null);
            if (_config.EnableRoomWalk && !room.Focused && room.Door != 0 && room.Motion is { } motion &&
                h.ActiveSearchSpotIds?.Contains(spot) == true && exp.RemainingSearchCount > 0 && exp.RadarEnabled &&
                h.CoinFlipQte == null && !h.CoinFlipAbilityActive && _pendingTrickTarget == null &&
                !s.PlayerBusted && !s.FemmeBusted && _appliedTimeDilation == 1 && NeedsRoomPose &&
                AutopilotGuardrails.CheckIrreversibleRedlines(s, _config, proposedActionId:$"search:spot_{spot}").Allowed)
            {
                var (start, progress, last) = _walk.Value;
                var p = motion.Pose;
                if (last == null || Math.Abs(last.X - p.X) >= 2 || Math.Abs(last.Y - p.Y) >= 2 ||
                    Math.Abs(Math.IEEERemainder(last.Yaw-p.Yaw,360)) >= 1 || Math.Abs(last.Pitch - p.Pitch) >= 1)
                    _walk = (start, now, p);
                if ((now - _walk.Value.Progress).TotalSeconds >= 20) return Stop("20 秒未见位置或视角变化");
                return Wait() with {RoomWalk=new(s.GameLevel,s.Round,spot,name,motion)};
            }
            if ((now - _walk.Value.Progress).TotalSeconds >= 20) return Stop(_detailZh);
            return Wait();
        }
        // Stop publishing poses before interacting. Any prior movement must
        // expire and the game's focus must still be present on a fresh sample.
        if (_config.EnableRoomWalk && _walk != null &&
            (now - (_doorFocusSince ??= now)).TotalMilliseconds < 250) return Wait();
        if (!AutopilotGuardrails.CheckIrreversibleRedlines(s, _config, proposedActionId:$"search:spot_{spot}").Allowed)
            return Stop("交互触发剧情护栏");
        _lastActionUtc = now;
        if (!_native.InteractSearchSpot(h.SearchModeSubsystemPtr, spot)) return Stop($"Spot {spot} 原生拒绝交互");
        _walk = null;
        _doorFocusSince = null;
        _room = visit with {Step=outer ? RoomStep.DoorMenu : RoomStep.ExitMenu, Door=room.Door, Since=now};
        _detailZh = $"visit:door Spot {spot} 已派发，待核实菜单";
        return BuildTickOutput(prev, false, _detailZh);
    }
}
