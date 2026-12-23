using System;
using System.Collections.Generic;
using System.Linq;
using Dgr.Solver.Model;

namespace Dgr.Ue5Probe.Actuator;

// This is a selector for existing game-thread actions, never an input endpoint.
// The only writer outside Tick is ReceiveTableReply, under BridgeSession's supervisor lock.
public sealed partial class InProcessNativeSupervisor
{
    private const int TableDeadlineMs = 750;
    private sealed class TableTurn(PendingDecisionRequest request)
    {
        internal readonly PendingDecisionRequest Request = request;
        internal readonly long Start = Environment.TickCount64;
        internal TableChoice? Choice;
        internal bool? Front;
        internal bool Toast;
        internal bool Announced;
        internal bool Expired(DateTime now) =>
            Environment.TickCount64 - Start >= TableDeadlineMs || (now - Request.CreatedUtc).TotalMilliseconds >= TableDeadlineMs;
    }
    private TableTurn? _table;

    // In the bar a purchase is a separate authority from a card. Wait for
    // its exact debit, same interactable and the command-owned prayer movie.
    private SupervisorTickOutput? TrySkipSoulMovie(AutopilotStatusId previous, LiveSnapshot s,
        NativeActionHandles h, DateTime now)
    {
        if (!_config.EnableBattleSkip || !_config.TableH3 || !_config.RouteH3 || _soulMovie is not { } purchase ||
            s is not { InMatch:false, Phase:"bar_exploration", CurrentActor:"player", IsDiscardMode:false,
                UiFocus:{ActiveWidgetClass:null, ActiveSubWidgetClass:null,
                    HandChoiceSide:null, DialogueWaitingForNext:false, IsGameMenuOpen:false},
                Exploration:{IsChallengeMode:false, IsWinSearch:true, ActiveSoulChoice:{IsKeySoul:false} offer},
                Story:{DirectorEvent:false, Challenge:false, Registered:[], Scripts:[{Asset:"CS_Search_AcquireSoul",
                    Command:"BCS_ChobiCommand_PlaySkillMovie", Ptr:>0, Instance:>0}]}} ||
            (s.UiFocus.ActorSelectionEnabled && !EmptyBarSelector(s,h)) ||
            h is not { SearchPlayerPossessed:true, IsSearchEventScene:false, TopUINavWidgetPtr:0,
                PlayerActorPtr:>0, UINavPcPtr:>0, CurrentInteractingObjectPtr:>0, InteractingSpotId:>0,
                HandChoiceLeftCompPtr:0, HandChoiceRightCompPtr:0, HandCardsDiscardMode:false,
                ActiveMainGameStateClass:null, ActiveSkillSelectGlassClass:null,
                BattleMovie:{Kind:"soul",Owner:>0,Button:>0,Available:true,Pressed:false} movie } ||
            h.ChoiceButtonCompPtrs is {Count:>0} || h.InfoOkButtonPtr!=0 || s.EndingPlan?.IsActive==true ||
            (s.GameLevel,s.Round,h.PlayerActorPtr,s.PlayerCoins,offer.SoulKey)!=
                (purchase.Level,purchase.Round,purchase.Player,purchase.Net,purchase.Key) ||
            _submittedSoul!=(h.CurrentInteractingObjectPtr,h.InteractingSpotId) || h.InteractingSpotId!=offer.SpotId ||
            (now-purchase.Time).TotalSeconds is <0 or >6 || (now-_lastActionUtc).TotalMilliseconds<MinNativeActionIntervalMs ||
            !AutopilotGuardrails.CheckIrreversibleRedlines(s,_config,proposedActionId:"animation:skip").Allowed)
            return null;
        _soulMovie=null; // one try even if the button refuses
        _lastActionUtc=now;
        int result=_native.RequestBattleMovieSkip(movie.Owner);
        _native.Log(result>0?0:1,$"[L6] soul movie Skip rc={result} r={s.Round} spot={offer.SpotId}");
        _detailZh=result>0?"已点本次取魂演出的跳过，等待关闭":"取魂演出未接受跳过，等待自然结束";
        _status=AutopilotStatusId.Running;
        return BuildTickOutput(previous,false,executedSummary:result>0?_detailZh:null);
    }

    // Check and Heaven take a card from the hand before asking for a target.
    // The reveal/change wait cannot finish until the player picks.
    // Remember only a real H3 widget press and the public cup it targeted.
    private sealed record TargetOrigin(int Level, int Epoch, ulong Actor, ulong Selection, ulong Glass);
    private TargetOrigin? BindTargetOrigin(LiveSnapshot s, NativeActionHandles h, string rule, int slot)
    {
        if (!_config.EnableBattleSkip || !_config.TableH3 || !_tableVisited ||
            rule is not ("check" or "heaven_or_hell") ||
            (rule=="heaven_or_hell" && (!_config.CoinAim || _table?.Front==null)) ||
            _table?.Choice is not {Stage:"hand",Source:"H3"} || h.PlayerActorPtr==0 ||
            h.ActorSelectionSubsystemPtr==0 || h.CupSlotActorPtrs is not {Count:3} cups ||
            !cups.TryGetValue(slot,out var glass) || glass==0 || cups.Values.Distinct().Count()!=3)
            return null;
        return new(s.GameLevel,s.CupOrderEpoch,h.PlayerActorPtr,h.ActorSelectionSubsystemPtr,glass);
    }

    private bool ReadyForPendingTarget(LiveSnapshot s, NativeActionHandles h, PendingTrickTarget p, DateTime now)
    {
        bool coin=p.RuleId=="heaven_or_hell";
        if(coin)
        {
            if(!_config.CoinAim || _appliedTimeDilation!=1f || p.Coin==null || _pendingCoin!=null ||
                h is not {CoinTargetReady:true, CoinFlipAbilityActive:true,
                    ActiveSkillSelectGlassClass:"GA_SkillEffect_SelectGlass_ChangeDrinkByCoinflip_C",
                    RegisteredCupSlots:{Count:3} slots} || slots.Distinct().Count()!=3 ||
                slots.Any(slot=>slot is <0 or >2))return false;
        }
        else if(p.RuleId!="check" || h.CoinFlipAbilityActive ||
            h.ActiveSkillSelectGlassClass!="GA_SkillEffect_SelectGlass_CheckGlassAlcohol_C")return false;
        if (!_config.EnableBattleSkip || !_config.TableH3 || p.Origin is not { } origin ||
            (s.GameLevel,s.Round,s.Turn,s.CupOrderEpoch)!=(origin.Level,p.Round,p.Turn,origin.Epoch) ||
            (now-p.ArmedUtc).TotalMilliseconds is <1000 or >=4500 ||
            s is not { InMatch:true, Phase:"trick_and_drink", CurrentActor:"player", Exploration:null,
                PlayerBusted:false, FemmeBusted:false, IsDiscardMode:false, IsReverseGlassSelect:false,
                UiFocus:{ActorSelectionEnabled:true, ActiveWidgetClass:null, ActiveSubWidgetClass:null,
                    DialogueWaitingForNext:false, HandChoiceSide:null, IsGameMenuOpen:false} } ||
            s.EndingPlan?.IsActive==true || s.Progress?.Challenge==true ||
            h is not {ActiveMainGameStateClass:"GA_MainGameState_SelectTrickCard_C",
                IsSearchEventScene:false, TopUINavWidgetPtr:0, HandChoiceLeftCompPtr:0, HandChoiceRightCompPtr:0,
                HandCardsDiscardMode:false, CoinFlipQte:null} ||
            h.BattleMovie is {Available:true} || h.ChoiceButtonCompPtrs is {Count:>0} ||
            h.PlayerActorPtr!=origin.Actor || h.ActorSelectionSubsystemPtr!=origin.Selection ||
            h.RegisteredCupSlots?.Contains(p.TargetCupSlot)!=true ||
            h.CupSlotActorPtrs is not {Count:3} cups || !cups.TryGetValue(p.TargetCupSlot,out var glass) ||
            glass!=origin.Glass || cups.Values.Distinct().Count()!=3 ||
            s.PlayerTricks.Count(t=>!t.IsPassive && t.RuleId==p.RuleId)!=p.PreCardCount-1 ||
            s.CupPosteriors.Count!=3 || s.CupPosteriors.Any(c=>c.Consumed) ||
            s.CupPosteriors.Count(c=>c.SlotIndex==p.TargetCupSlot && (coin || c.KnownBaseProof==null))!=1)
            return false;
        return AutopilotGuardrails.CheckIrreversibleRedlines(s,_config,proposedActionId:"trick:"+p.RuleId).Allowed;
    }

    private SupervisorTickOutput ConfirmPendingGlass(AutopilotStatusId previous, LiveSnapshot s, NativeActionHandles h,
        DateTime now, PendingTrickTarget p, ulong target)
    {
        var result=ExecuteNativeActionWithStallGuard(previous,s,now,
            $"TRICK_TARGET|{s.Round}|{s.Turn}|{p.RuleId}@{p.TargetCupSlot}",
            () => _native.SelectAndConfirmActor(h.ActorSelectionSubsystemPtr,target),
            $"酒诡「{p.RuleId}」直指目标{FormatCupPos(p.TargetCupSlot,s.SlotLabels)}");
        if (!string.IsNullOrEmpty(result.ExecutedKeySummary))
        {
            _pendingCoin = p.Coin is { } intent ? (s.Round,s.Turn,intent) : null;
            _pendingTrickTarget = null;
        }
        return result;
    }
    // During a successful selection the game can still expose the old
    // SelectGlassPlayer ability and register other cups for a few frames.
    // A consumed flag alone is insufficient (Check can also set it).
    private (int Level,int Round,int Turn,int Epoch,int Slot,ulong Glass,DateTime Sent)? _drinkReceipt;
    private bool ClosingGlass(LiveSnapshot s,NativeActionHandles h,DateTime now)
    {
        if (_drinkReceipt is not { } r) return false;
        if (!s.InMatch || !IsPlayerGlassPhase(h) ||
            (r.Level,r.Round,r.Turn,r.Epoch)!=(s.GameLevel,s.Round,s.Turn,s.CupOrderEpoch) ||
            (now-r.Sent).TotalMilliseconds>=SameActionProgressCooldownMs)
        {
            _drinkReceipt=null;
            return false;
        }
        return _config.TableH3 && _config.IsSolverAutopilotMode && !s.IsReverseGlassSelect &&
            s.Phase=="trick_and_drink" && s.CurrentActor=="player" && h.ActiveSkillSelectGlassClass==null &&
            s.ForcedDrinksRemaining<2 && h.CupSlotActorPtrs?.GetValueOrDefault(r.Slot)==r.Glass &&
            s.TurnUsedTricks?.Any(v=>v.StartsWith("双杯双饮",StringComparison.Ordinal))!=true &&
            s.CupPosteriors.Any(c=>c.SlotIndex==r.Slot && c.Consumed);
    }
    private bool _tableVisited;

    internal bool ReceiveTableReply(string token, string? action, bool? front, bool toast = false)
    {
        if (!_config.TableH3 || !_config.IsSolverAutopilotMode || !_config.AllowAutopilotInput ||
            _config.AutopilotPaused || _humanTakeoverPaused || _status != AutopilotStatusId.Running ||
            _table is not { Choice: null } turn || turn.Request.TurnToken != token || turn.Expired(_utcNow()))
            return false;
        var req = turn.Request;
        bool allowed = action != null && req.LegalActions.Any(o => o.ActionId == action) &&
            front.HasValue == action.StartsWith("trick:heaven_or_hell#", StringComparison.Ordinal);
        allowed &= !toast || (_config.RouteH3 && req.TableStage == "search" && action == "search:spot_13");
        turn.Toast = allowed && toast;
        turn.Front = allowed ? front : null;
        turn.Choice = new(req.RequestId, req.TableStage!, allowed ? "H3" : "Cortico",
            allowed ? action! : req.FallbackActionId!, allowed ? null : action == null ? "host" : "illegal");
        return allowed;
    }

    private string? TableStage(LiveSnapshot s, NativeDecisionContext ctx)
    {
        if (_config.RouteH3 && _config.TargetEnding == "none" && s.EndingPlan?.IsActive != true &&
            s is { Phase:"bar_exploration", InMatch:false, CurrentActor:"player", Exploration.IsChallengeMode:false,
                   NativeHandles.SearchPlayerPossessed:true })
        {
            // Only the normal public radar, bar exit and genuine two-button offers.
            // Never expose dialogue, story choices or ending selectors to the host.
            if (ctx.DecisionKey.StartsWith("SOUL|",StringComparison.Ordinal) &&
                s.NativeHandles.IsSoulHandChoice(s.UiFocus)) return "soul";
            if (ctx.DecisionKey.StartsWith("SEARCH|",StringComparison.Ordinal) ||
                ctx.DecisionKey.StartsWith("EXIT|",StringComparison.Ordinal)) return "search";
        }
        if (!s.InMatch || s.Exploration != null || s.CurrentActor != "player" || s.PlayerBusted || s.FemmeBusted ||
            s.EndingPlan?.IsActive == true) return null;
        return ctx.DecisionKey.Split('|', 2)[0] switch {
            "RACK" => "rack", "RULE" => "rule", "HANDCARDS" => "hand", "GLASS" => "glass",
            "DISCARD" => "discard", "HANDCHOICE" => s.Phase == "femme_rule_reveal" ? "rule" : "rack",
            "TABLE" => "unknown", // Missing ASC stage. Count the Cortico fallback, offer no host actions.
            _ => null
        };
    }

    // Build from live controls, never from host-supplied indices. Cortico's Top 3
    // can suppress a playable card or collapse equivalent targets into just one.
    private static List<LegalActionOption> TableOptions(LiveSnapshot s, NativeActionHandles h,
        string stage, NativeDecisionContext ctx)
    {
        var list = new List<LegalActionOption>();
        if (stage is "search" or "soul")
        {
            if (!h.SearchPlayerPossessed || s.Exploration is not { IsChallengeMode: false } bar ||
                s.UiFocus is not { IsDifficultySelectOpen:false, ChoiceCount:0, WaitingInputCooldown:false }) return list;
            if (stage == "soul")
            {
                if (bar.ActiveSoulChoice is not { } offer || !h.IsSoulHandChoice(s.UiFocus) ||
                    h.InteractingSpotId != offer.SpotId) return list;
                foreach (var op in ctx.LegalActions)
                    if (op.ActionId == "soul:skip" ||
                        (op.ActionId == "soul:acquire" && offer.CanAcquire && !offer.AlreadyOwned &&
                         offer.EffectiveCoinCost >= 0 && offer.EffectiveCoinCost <= s.PlayerCoins &&
                         (!offer.IsCursed || bar.OwnedCursedSoulCount < 2))) list.Add(op);
                return list;
            }
            if (h.IsSearchEventScene || h.CurrentInteractingObjectPtr != 0 || h.TopUINavWidgetPtr != 0 ||
                h.ActiveSearchSpotIds == null || bar.ActiveSoulChoice != null || !bar.RadarEnabled) return list;
            foreach (var op in ctx.LegalActions)
            {
                if (!op.ActionId.StartsWith("search:spot_", StringComparison.Ordinal) ||
                    !int.TryParse(op.ActionId.AsSpan(12), out int id) || id < 1 || id > 255 ||
                    !h.ActiveSearchSpotIds.Contains(id)) continue;
                if (id == (bar.IsWinSearch ? 13 : 15) && bar.RemainingSearchCount > 0) list.Add(op);
                else if (bar.RadarTargets?.Any(t => t.SpotId == id &&
                    (t.TargetKind == "rabbit" || (bar.RemainingSearchCount > 0 && t.EffectiveCoinCost >= 0 &&
                     t.EffectiveCoinCost <= s.PlayerCoins && (!t.IsCursed || bar.OwnedCursedSoulCount < 2)))) == true)
                    list.Add(op);
            }
            return list;
        }
        if (stage == "unknown" || s.IsReverseGlassSelect) return list;
        if (s.UiFocus is not { ChoiceCount: 0, IsDifficultySelectOpen: false } ui ||
            (ui.ActiveSubWidgetClass != null && ui.ActiveSubWidgetClass != ui.ActiveWidgetClass)) return list;
        if (stage == "glass")
        {
            if (!ui.ActorSelectionEnabled || h.ActorSelectionSubsystemPtr == 0 || h.CupSlotActorPtrs == null ||
                h.RegisteredCupSlots == null || s.CupPosteriors.Select(c => c.SlotIndex).Distinct().Count() != 3) return list;
            foreach (var c in s.CupPosteriors.OrderBy(c => c.SlotIndex))
                if (!c.Consumed && c.SlotIndex is >= 0 and < 3 && h.RegisteredCupSlots.Contains(c.SlotIndex) &&
                    h.CupSlotActorPtrs.TryGetValue(c.SlotIndex, out var ptr) && ptr != 0)
                    list.Add(new($"drink:cup_{c.SlotIndex}", $"喝{FormatCupPos(c.SlotIndex, s.SlotLabels)}"));
            return list;
        }
        if (h.UINavPcPtr == 0 || h.TopUINavWidgetPtr == 0) return list;
        if (stage is "rack" or "rule")
        {
            if (ui.ActiveWidgetClass != "WB_Choise_C") return list;
            foreach (var o in ctx.LegalActions)
                if (o.ActionId switch {
                    "rack:confirm" => s.RackPreview != null && h.HandChoiceRightCompPtr != 0,
                    "rack:reroll" => s.RackPreview?.CanReroll == true && h.HandChoiceLeftCompPtr != 0,
                    "rule:accept" => s.RuleSuggestion != null && h.HandChoiceRightCompPtr != 0,
                    "rule:reroll" => AutopilotGuardrails.CanRerollRule(s) && h.HandChoiceLeftCompPtr != 0,
                    _ => false
                }) list.Add(o);
            return list;
        }
        if (h.HandCardsWidgetPtr != h.TopUINavWidgetPtr || ui.ActiveWidgetClass != "WB_MainGame_BeforeStart_V2_C")
            return list;
        if (stage == "discard")
        {
            if (ctx.Discard == null || !s.IsDiscardMode || s.DiscardRequiredCount < 1 ||
                ctx.Discard.Count(c => c.Selected) != s.DiscardSelectedCount) return list;
            for (int i = 0; i < ctx.Discard.Count; i++)
                if ((ctx.Discard[i].Selected || s.DiscardSelectedCount < s.DiscardRequiredCount) &&
                    ctx.LegalActions.FirstOrDefault(o => o.ActionId == $"discard:toggle_{i}") is { } toggle)
                    list.Add(toggle);
            if (h.DiscardCanConfirm && s.DiscardSelectedCount == s.DiscardRequiredCount &&
                ctx.LegalActions.FirstOrDefault(o => o.ActionId == "discard:confirm") is { } confirm)
                list.Add(confirm);
            return list;
        }
        if (h.DuelButtonCompPtr != 0) list.Add(new("turn:duel", "对决"));
        if (h.HandCardWidgets == null || s.CupPosteriors.Count != 3 ||
            s.CupPosteriors.Any(c => c.Consumed || c.SlotIndex is < 0 or > 2) ||
            s.CupPosteriors.Select(c => c.SlotIndex).Distinct().Count() != 3) return list;
        foreach (var t in s.PlayerTricks)
        {
            if (t.IsFaceDown || t.IsSealed || t.IsPassive || t.DenyReason != TrickUseDenyReason.None ||
                t.DataAssetPtr == 0 || t.CoinCost > s.PlayerCoins) continue;
            string id = $"trick:{t.RuleId}#{t.InstanceId}";
            ParseTrickAction(id, out _, out var skill, out _);
            var ptr = ResolveHandCardWidgetClickPtr(h.HandCardWidgets, t.RuleId, skill);
            if (ptr == 0 || !h.HandCardWidgets.Any(w => w.ClickTargetPtr == ptr && w.DataAssetPtr == t.DataAssetPtr &&
                w.CanSelect && !w.IsFaceDown && w.RuleId == t.RuleId)) continue;
            string label = $"发动{t.DisplayNameZh}";
            if (t.RuleId is "check" or "demons_blessing" or "breakthrough" or "heaven_or_hell")
            {
                for (int i = 0; i < 3; i++)
                    list.Add(new($"{id}@cup_{i}", $"{label}→{FormatCupPos(i, s.SlotLabels)}"));
            }
            else if (t.RuleId is "cool_off" or "double_fist" or "bell_of_confusion" or "doping" or "pukey_kiss" or "resetting_shot")
                list.Add(new(id, label));
        }
        return list;
    }

    // Private identity only. Never put this key, a widget address or a data pointer on the wire.
    private static string TableKey(LiveSnapshot s, NativeActionHandles h, NativeDecisionContext ctx,
        List<LegalActionOption> options)
    {
        var cups = string.Join(",", s.CupPosteriors.Select(c =>
            $"{c.SlotIndex}:{c.Consumed}:{c.KnowledgeSource}:{c.KnownEffectiveProof}:{s.CupMultipliers?.GetValueOrDefault(c.SlotIndex)}:{h.CupSlotActorPtrs?.GetValueOrDefault(c.SlotIndex)}"));
        var hand = string.Join(",", s.PlayerTricks.Select(t =>
            $"{t.InstanceId}:{t.DataAssetPtr}:{t.Level}:{t.UnlockedLevel}:{t.IsSealed}:{t.IsFaceDown}:{t.DenyReason}:{t.CoinCost}:{t.AutoRemoveRemainTurn}"));
        var widgets = h.HandCardWidgets == null ? "" : string.Join(",", h.HandCardWidgets.Select(w =>
            $"{w.WidgetPtr}:{w.DataAssetPtr}:{w.ClickTargetPtr}:{w.CanSelect}:{w.IsSelectedForDiscard}"));
        var progress = s.Progress == null ? "" : $"{s.Progress}:{string.Join(",", s.Progress.Souls)}:{string.Join(",", s.Progress.Keys)}";
        if (s.Exploration is { } exp)
        {
            var targets = string.Join(",", exp.RadarTargets?.Select(t =>
                $"{t.SpotId}:{t.SoulKey}:{t.EffectiveCoinCost}:{t.IsCursed}") ?? Array.Empty<string>());
            progress += $"|{h.PlayerActorPtr}:{h.SearchModeSubsystemPtr}:{h.CurrentInteractingObjectPtr}:{h.InteractingSpotId}" +
                $"|{exp.IsWinSearch}:{exp.RemainingSearchCount}:{exp.MaxSearchCount}:{exp.ActiveSoulChoice}:{exp.OwnedCursedSoulCount}:" +
                $"{exp.FamInRoom}:{exp.BarDrinkUsed}:{string.Join(",", s.PendingSouls ?? Array.Empty<string>())}:{targets}";
        }
        return $"{progress}|{ctx.DecisionKey}|{s.GameLevel}|{s.Phase}|{s.CupOrderEpoch}|{s.PlayerDrunk}/{s.PlayerCap}/{s.PlayerCoins}|{s.FemmeDrunk}/{s.FemmeCap}|{s.FamRuleGauge}|" +
            $"{s.ActiveRule.RuleId}:{string.Join(",", s.ComboRules.Select(r => r.RuleId))}|{s.TrickTaxCoinCost}:{s.SoulRequiredAlcoholOffset}:{s.PlayerHandLimit}|" +
            $"{s.RequiredAlcoholAddition}:{s.RequiredAlcoholMultiplier}:{s.IsReverseGlassSelect}:{s.ForcedDrinksRemaining}:{s.PendingOpponentForcedDrinks}:{s.PlayerRedirectGainToOpponent}|" +
            $"{string.Join(",", s.ActiveRestrictions ?? Array.Empty<string>())}|" +
            $"{h.ActiveMainGameStateClass}:{h.ActiveSkillSelectGlassClass}:{h.UINavPcPtr}:{h.TopUINavWidgetPtr}:{h.HandChoiceLeftCompPtr}:{h.HandChoiceRightCompPtr}:{h.DuelButtonCompPtr}:{h.ActorSelectionSubsystemPtr}|" +
            $"{s.RackPreview?.RerollCoinCost}:{string.Join(",", s.RemainingPool.Select(b => b.BottleId))}|{cups}|{hand}|{widgets}|" +
            $"{string.Join(",", s.TurnUsedTricks ?? Array.Empty<string>())}|{string.Join(",", options.Select(o => o.ActionId))}";
    }

    private SupervisorTickOutput? SelectTableAction(AutopilotStatusId previous, LiveSnapshot s, NativeActionHandles h,
        DateTime now, string stage, ref NativeDecisionContext ctx, out string? action)
    {
        action = null;
        _tableVisited = true;
        _status = AutopilotStatusId.Running;
        var options = TableOptions(s, h, stage, ctx);
        string key = TableKey(s, h, ctx, options);
        if (_table == null || _table.Request.DecisionKey != key ||
            (_table.Announced && _table.Choice is { Source: "Cortico" } prior && prior.ActionId != ctx.DefaultActionId))
        {
            var request = new PendingDecisionRequest(Guid.NewGuid().ToString("N"), key, s.Phase, s.Round, s.Turn,
                s.CupOrderEpoch, ctx.PromptZh, options, ctx.DefaultActionId, false, TableDeadlineMs, now)
                { TableStage = stage, RequestId = ++_tokenSeq, Discard = ctx.Discard };
            _table = new(request);
            _detailZh = $"等待 H3 #{request.RequestId} ({stage})";
            return BuildTickOutput(previous, false) with { NewDecisionRequest = request };
        }
        var pending = _table.Request;
        if (!_table.Announced && _table.Expired(now))
        {
            _table.Choice = new(pending.RequestId, stage, "Cortico", ctx.DefaultActionId, "timeout");
            _table.Front = null;
            _table.Toast = false;
        }
        if (_table.Choice == null) return BuildTickOutput(previous, false);
        // Rebuilt on this tick. A valid H3 action must still be present exactly.
        var choice = _table.Choice;
        if (choice.Source == "H3")
        {
            if (!options.Any(o => o.ActionId == choice.ActionId)) { _table = null; return BuildTickOutput(previous, false); }
            ctx = ctx with { LegalActions = options };
        }
        else if (!_table.Announced) _table.Choice = choice = choice with { ActionId = ctx.DefaultActionId };
        action = choice.ActionId;
        return null;
    }

    // H3's toast means both sides start with +1. The host can express only
    // that intention on the verified stool action. All actual UI bindings
    // stay local, including the one public prop in CS_Search_BarDrink.
    private (int Chapter, int Round)? _toastPlan;
    private sealed record ToastOwner(ulong Instance, ulong Search, ulong Player, ulong Stool, ulong Selection);
    private ToastOwner? _toastOwner;
    private bool _toastGlassSent;
    private DateTime _toastAttempt, _toastBlockedSince;
    private int _toastRetries;

    private void ClearToast()
    {
        _toastPlan = null;
        _toastOwner = null;
        _toastGlassSent = false;
        _toastRetries = 0;
        _toastBlockedSince = _toastAttempt = default;
    }

    private static ToastOwner? CurrentToastOwner(LiveSnapshot s) =>
        s is { InMatch:false, Phase:"bar_exploration",
            NativeHandles:{SearchPlayerPossessed:true, InteractingSpotId:13, CurrentInteractingObjectPtr:>0,
                SearchModeSubsystemPtr:>0, PlayerActorPtr:>0, ActorSelectionSubsystemPtr:>0} h,
            Story:{Challenge:false, Scripts:[{Instance:>0, Ptr:>0,
                Asset:"CS_Serach_ConfirmFinishSearch" or "CS_Search_BarDrink"} script]} }
            ? new(script.Instance,h.SearchModeSubsystemPtr,h.PlayerActorPtr,h.CurrentInteractingObjectPtr,h.ActorSelectionSubsystemPtr)
            : null;

    private string? ToastOption(LiveSnapshot s)
    {
        if (!_config.RouteH3 || !_config.IsSolverAutopilotMode || _config.TargetEnding != "none" ||
            _toastPlan != (s.GameLevel,s.Round) || s.EndingPlan?.IsActive == true ||
            s is not {InMatch:false, Phase:"bar_exploration",
                Exploration:{IsWinSearch:true, IsChallengeMode:false, BarDrinkUsed:false, ActiveSoulChoice:null},
                NativeHandles:{SearchPlayerPossessed:true, ChoiceButtonCompPtrs:{Count:>0} buttons},
                UiFocus:{ChoiceTexts:{Count:>0} choices,WaitingInputCooldown:false} ui,
                Story:{Challenge:false} story} ||
            (ui.ActiveSubWidgetClass ?? ui.ActiveWidgetClass) != "WB_ChoiseSimple_C" ||
            CurrentToastOwner(s) == null || story.Scripts is not [{Asset:"CS_Serach_ConfirmFinishSearch",
                Command:"BCS_ChobiCommand_WaitChoice" or "BCS_ChobiCommand_WaitChoiceWithHelp"}] ||
            choices.Count!=buttons.Count || choices.Count!=ui.ChoiceCount ||
            !choices.Any(t=>t.Trim() is "和梵一决胜负" or "想继续")) return null;
        int index=-1;
        for (int i=0;i<choices.Count;i++)
            if (choices[i].Trim()=="陪我喝一杯")
            {
                if (index!=-1 || buttons[i]==0 || buttons.Count(b=>b==buttons[i])!=1) return null;
                index=i;
            }
        return index<0 ? null : $"choice:{index}";
    }

    private SupervisorTickOutput? HandleToastGlass(AutopilotStatusId prev, LiveSnapshot s,
        NativeActionHandles h, DateTime now, bool safe)
    {
        if (_toastPlan != null && (_toastPlan != (s.GameLevel,s.Round) || s.InMatch)) ClearToast();
        bool selecting = s.Story?.Scripts.Any(c => c.Command == "BCS_ChobiCommand_WaitSelectGlass") == true;
        bool stool = s is {InMatch:false, Phase:"bar_exploration",
            Exploration:{IsWinSearch:true, BarDrinkUsed:true, IsChallengeMode:false},
            NativeHandles:{SearchPlayerPossessed:true, InteractingSpotId:13,CurrentInteractingObjectPtr:>0}};
        if (!selecting)
        {
            _toastBlockedSince = default;
            if (_toastGlassSent && s.Exploration?.BarDrinkUsed == true && s.UiFocus?.ActorSelectionEnabled == false &&
                s.Story is {Challenge:false, Registered.Length:0})
            {
                ClearToast();
                _waitingForStart = false;
                _native.Log(0, "[L6] toast glass acknowledged");
            }
            return null;
        }
        if (_toastOwner == null && !stool) return null;
        SupervisorTickOutput Blocked(string reason)
        {
            if (_toastBlockedSince == default) _toastBlockedSince = now;
            if ((now-_toastBlockedSince).TotalSeconds >= 8)
                return StopUnverified(prev,now,"吧台干杯未确认，停止操作，"+reason);
            _status = AutopilotStatusId.Running;
            _detailZh = "等待吧台单杯确认，"+reason;
            return BuildTickOutput(prev,false);
        }
        _status = AutopilotStatusId.Running;
        _detailZh="等待吧台单杯确认";
        if (_toastGlassSent) return Blocked("已派发，未见选杯结束");
        if (_toastOwner == null) return Blocked("本次会话没有选择陪我喝一杯的回执");
        if (!stool || s.Story is not {Challenge:false} story || _toastOwner != CurrentToastOwner(s))
            return Blocked("13 号交互、脚本实例或选择器不连续");
        if (story.Registered is not [{Label:"1",Ptr:>0} cup] ||
            story.ToastProbe is not ("label_and_id" or "id_only"))
            return Blocked("单杯证据不足 "+(story.ToastProbe ?? "no_probe"));
        if (!safe || h.UINavPcPtr==0 || h.ActorSelectionSubsystemPtr==0 ||
            h.ActiveSkillSelectGlassClass!=null || h.TopUINavWidgetPtr!=0 || h.HandCardsWidgetPtr!=0 ||
            h.HandChoiceLeftCompPtr!=0 || h.HandChoiceRightCompPtr!=0 || h.ChoiceButtonCompPtrs is {Count:>0} ||
            s.UiFocus is not {ActorSelectionEnabled:true,ChoiceCount:0,DialogueWaitingForNext:false,
                ActiveWidgetClass:null, ActiveSubWidgetClass:null} || s.IsDiscardMode ||
            s.Exploration?.ActiveSoulChoice!=null ||
            s.EndingPlan?.IsActive==true || _config.TargetEnding!="none" ||
            story.IsFinal ||
            !AutopilotGuardrails.CheckIrreversibleRedlines(s,_config,proposedActionId:"story:toast").Allowed)
            return Blocked("输入条件或剧情护栏未通过");
        if (_toastRetries>=3) return Blocked("三次派发均被拒绝");
        if ((now-_lastActionUtc).TotalMilliseconds<MinNativeActionIntervalMs ||
            (_toastRetries>0 && (now-_toastAttempt).TotalSeconds<2))
            return BuildTickOutput(prev,false);
        _toastAttempt = _lastActionUtc = now;
        _toastRetries++;
        _toastGlassSent = _native.SelectAndConfirmActor(h.ActorSelectionSubsystemPtr,cup.Ptr);
        if (_toastGlassSent) _toastBlockedSince = now;
        return BuildTickOutput(prev,false,executedSummary:_toastGlassSent?"H3 吧台干杯，确认唯一剧情杯":null);
    }
}
