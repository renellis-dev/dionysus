using System;
using System.Collections.Generic;
using System.Linq;
using Dgr.Solver.Catalog;
using Dgr.Solver.Engine;
using Dgr.Solver.Model;
using Dgr.Solver.Planning;
using Dgr.Solver.Rules;

namespace Dgr.Ue5Probe.Actuator
{
    /// <summary>
    /// Stage 2 In-Process Native Supervisor (Scheme A: version.dll + hostfxr):
    /// - Zero SendInput, zero W/A/S/D focus stepping, zero foreground window requirement (works minimized/background).
    /// - Directly invokes verified UE 5.8 C++ functions on GameThread via INativeGameBridge:
    ///   * Table cups &amp; exact trick cards (SetInputMode + SetSelectedActor + HandleConfirmInput)
    ///   * UINav buttons (NotifyNavigatedTo + SimulateSelect / SimulateReturn)
    ///   * Non-branching dialogue &amp; comic skip (CompleteDialogueReveal + Chobi Input.Next + RequestSkip)
    ///   * 3D Bar Exploration zero-walking interaction (FindInteractObject + CanAcceptInteractInput + virtual Interacted)
    ///   * Global TimeDilation (1.0x..10.0x) with automatic 1.0x restore on pause/guardrail/disconnect
    /// - Enforces all hard safety guardrails (#1 hardware lock, #3 pause/emergency stop, #4 anti-replay/readiness, #5 SettingConfirmDialog &amp; 11-ending redlines).
    /// </summary>
    public sealed partial class InProcessNativeSupervisor : IAutopilotSupervisor
    {
        private const int MinNativeActionIntervalMs = 130;
        private const int SameActionProgressCooldownMs = 450;
        private const int L1StallTimeoutMs = 1500;
        private const int DuelTransitionTimeoutMs = 3000;
        private const int L1MaxRetries = 2;
        private const int OneShotStallTimeoutMs = 8000;
        private const int OneShotQuietMs = 1500;
        private DateTime _lastOneShotUtc = DateTime.MinValue;
        private string? _lastOneShotPhase;
        private const int TimeDilationRefreshMs = 2000;
        private const int PendingTargetCupTimeoutMs = 15000;

        private static readonly ExpectiminimaxSolver SkillTargetSolver = new();
        private static readonly SolveBudget SkillTargetSolveBudget = new(
            MaxDepth: 4,
            MaxNodes: 8000,
            MaxTimeMs: 120,
            TopK: 1,
            Opponent: OpponentModel.CanonicalScripted);

        private readonly INativeGameBridge _native;
        private readonly Func<DateTime> _utcNow;

        private AutopilotRuntimeConfig _config = new();
        private AutopilotStatusId _status = AutopilotStatusId.Idle;
        private string _detailZh = "进程内原生观战模式";
        private bool _humanTakeoverPaused;
        private string? _humanTakeoverReasonZh;

        private int _tokenSeq;
        private int _rescueSeq;
        private DateTime _lastActionUtc = DateTime.MinValue;
        private DateTime _lastSkipRequestUtc = DateTime.MinValue;
        private (int Round,int Turn,ulong Widget,ulong Button) _skippedBattle;
        private DateTime _lastTimeDilationSyncUtc = DateTime.MinValue;
        private float _appliedTimeDilation = 1.0f;

        // Stage 3: 0ms ProcessEvent watchlist & 60fps CoinFlip / Heaven-or-Hell QTE sniper state
        private string _lastWatchSig = string.Empty;
        private string _armedCoinFlipSig = string.Empty;
        private string _firedCoinFlipSig = string.Empty;
        private bool _coinFlipSnipeArmed;
        private int _activeTickDirtyFlags;

        // Dual-track pet_play decision state
        private PendingDecisionRequest? _pendingDecision;
        private string? _approvedDecisionKey;
        private string? _approvedActionId;

        // Two-step trick card target cup state (for Check / Demon's Blessing / Breakthrough / Heaven or Hell)
        private PendingTrickTarget? _pendingTrickTarget;
        private (int Round, int Turn, CoinIntent Intent)? _pendingCoin;
        private (int Level, int Round, int Turn, DateTime SentUtc)? _pendingDuel;
        // Count calls against the same hand, independently of H3 token renewals,
        // changing cup epochs, focus churn and L1's own backoff/retry counter.
        private (int Level, int Round, int Turn, int Me, int Foe, int Coins, int Hand) _duelHand;
        private int _duelCalls;
        private bool _duelRecoveryTried;
        private DateTime _duelRetryAfter;
        private PendingRuleChange? _pendingRuleChange;
        private sealed record PendingRuleChange(int Level, int Round, int Turn, int Coins,
            FemmeRuleSuggestionPreview Offer, DateTime SentUtc, int Attempts)
        {
            internal bool Retrying;
        }

        // Per-requestId cooldowns so dirty ProcessEvent frames never spam CompleteDialogueReveal / Input.Next
        private int _lastDialogueRevealReqId = -1;
        private DateTime _lastDialogueRevealUtc = DateTime.MinValue;
        private (ulong Dialogue, int Request, ulong Owner) _lastDialogueNext;
        private (int Level, int Round, int Turn, string? Rule) _acceptedRule;
        private (int Level, int Round, ulong Actor, string? Name) _storyPick;
        private DateTime _storyPickTime;
        private int _storyAttempts;
        private string? _finalChoice;
        private ulong _finalInstance;
        private int _finalRound;
        private string? _finalSource;
        private int _nextAttempts;
        private (string Class, ulong Widget) _lastInfo;
        private int _infoAttempts, _infoAbsent;
        private DateTime _infoAttemptUtc;
        private bool _infoTimeoutLogged, _infoAccepted;
        private (ulong Pawn, int Level, int Round) _barRun;
        private readonly HashSet<int> _visitedSpots = new();
        private readonly HashSet<int> _unavailableSpots = new();
        private (ulong Object, int Spot) _submittedSoul;
        private sealed record SoulPurchase(int Level,int Round,ulong Player,string Key,int Net,DateTime Time);
        private SoulPurchase? _soulMovie;
        private int _pendingSpot, _spotAttempts, _beforeCoins, _beforeSearchCount;
        private int _beforeRabbitCount, _rabbitAbsent;
        private bool _sawInteraction, _spotSent, _waitingForStart, _retriedAfterLevelUp;
        private DateTime _spotSentUtc;
        private (ulong Pawn, int Round, int Request, int Exit, int Remaining) _idleBar;
        private DateTime _idleBarSince;
        private DateTime _lastDialogueNextUtc = DateTime.MinValue;

        // L0/L1 stall tracking
        private string _activeActionKey = string.Empty;
        private string _activeActionProgressSig = string.Empty;
        private DateTime _activeActionSinceUtc = DateTime.MinValue;
        private int _l1RetryCount;

        // L2 Visual Rescue state (kept as deterministic safety fallback for unknown modals)
        private string? _activeRescueToken;
        private string _rescueStalledSig = string.Empty;
        private int _rescueStepsUsed;
        private DateTime _lastRescueActionUtc = DateTime.MinValue;

        private sealed record PendingTrickTarget(
            int TargetCupSlot,
            string RuleId,
            int PreCardCount,
            int Round,
            int Turn,
            DateTime ArmedUtc,
            CoinIntent? Coin,
            TargetOrigin? Origin = null);

        public InProcessNativeSupervisor(INativeGameBridge nativeBridge, Func<DateTime>? utcNow = null)
        {
            _native = nativeBridge ?? throw new ArgumentNullException(nameof(nativeBridge));
            _utcNow = utcNow ?? (() => DateTime.UtcNow);
        }

        public AutopilotRuntimeConfig Config => _config;
        public AutopilotStatusId Status => _status;
        public string DetailZh => _detailZh;
        public string? ActiveRescueToken => _activeRescueToken;
        public PendingDecisionRequest? PendingDecision => _pendingDecision;
        public int RescueStepsUsed => _rescueStepsUsed;
        public bool IsHumanTakeoverPaused => _humanTakeoverPaused;
        public float AppliedTimeDilation => _appliedTimeDilation;

        public void UpdateConfig(AutopilotRuntimeConfig nextConfig)
        {
            _table = null;
            _soulMovie = null;
            bool wasPaused = _config.AutopilotPaused;
            bool wasAutopilot = _config.IsAutopilotMode && _config.AllowAutopilotInput;
            string prevMode = _config.BridgeMode;
            _config = nextConfig;
            if (!RoomRouteEnabled || _config.AutopilotPaused || !_config.AllowAutopilotInput) _room = null;
            if (!RoomRouteEnabled || _config.AutopilotPaused || !_config.AllowAutopilotInput) ClearToast();

            bool nowAutopilot = _config.IsAutopilotMode && _config.AllowAutopilotInput;
            if (!nowAutopilot || _config.AutopilotPaused)
            {
                ClearPendingDecision();
                _pendingTrickTarget = null;
                if (!nowAutopilot)
                {
                    ClearVisualRescue();
                }
            }

            if (wasPaused && !_config.AutopilotPaused)
            {
                _humanTakeoverPaused = false;
                _humanTakeoverReasonZh = null;
                if (_status is AutopilotStatusId.PausedHuman or AutopilotStatusId.Stopped or AutopilotStatusId.Degraded)
                {
                    _status = AutopilotStatusId.Idle;
                    _detailZh = "进程内原生托管已恢复";
                    ResetStallTracker();
                }
            }
            else if (nowAutopilot && !_config.AutopilotPaused &&
                     (!wasAutopilot || !string.Equals(prevMode, _config.BridgeMode, StringComparison.OrdinalIgnoreCase) || _config.IsSolverAutopilotMode))
            {
                _humanTakeoverPaused = false;
                _humanTakeoverReasonZh = null;
                if (_status is AutopilotStatusId.Degraded or AutopilotStatusId.Stopped)
                {
                    _status = AutopilotStatusId.Idle;
                    _detailZh = "全自动速刷已重新就绪";
                }
                ResetStallTracker();
            }
        }

        public void ResetTimeDilationImmediate()
        {
            _table = null;
            DisarmCoinFlipIfArmed();
            SyncTimeDilation(1.0f, _utcNow());
        }

        private string? _ordinaryCoin;
        private DateTime _ordinaryNext;
        private int _ordinaryAttempts;
        private bool _ordinarySent;

        private void DisarmCoinFlipIfArmed()
        {
            if (_ordinaryCoin != null)
            {
                _ordinaryCoin = null;
                _pendingCoin = null;
            }
            if (_coinFlipSnipeArmed || !string.IsNullOrEmpty(_firedCoinFlipSig))
            {
                _native.DisarmCoinFlipSnipe();
                _coinFlipSnipeArmed = false;
                _pendingCoin = null;
                _armedCoinFlipSig = string.Empty;
                _firedCoinFlipSig = string.Empty;
            }
        }

        private void SyncProcessEventWatchlist(NativeActionHandles? handles)
        {
            if (handles == null) return;
            ulong coinPtr = handles.CoinFlipQte?.CoinFlipWidgetPtr ?? 0;
            string sig = $"{handles.MainGameSubsystemPtr:X}|{handles.DirectorAscPtr:X}|{handles.ActorSelectionSubsystemPtr:X}|{handles.UINavPcPtr:X}|{handles.DialogueSubsystemPtr:X}|{handles.SearchModeSubsystemPtr:X}|{handles.TopUINavWidgetPtr:X}|{handles.HandCardsWidgetPtr:X}|{coinPtr:X}";
            if (sig == _lastWatchSig) return;
            _lastWatchSig = sig;

            Span<ulong> ptrs = stackalloc ulong[10];
            Span<int> bits = stackalloc int[10];
            int n = 0;
            AddWatch(ptrs, bits, ref n, handles.MainGameSubsystemPtr, NativeDirtyFlags.MainGame);
            AddWatch(ptrs, bits, ref n, handles.DirectorAscPtr, NativeDirtyFlags.MainGame);
            AddWatch(ptrs, bits, ref n, handles.ActorSelectionSubsystemPtr, NativeDirtyFlags.ActorSel);
            AddWatch(ptrs, bits, ref n, handles.UINavPcPtr, NativeDirtyFlags.UINav);
            AddWatch(ptrs, bits, ref n, handles.DialogueSubsystemPtr, NativeDirtyFlags.Dialogue);
            AddWatch(ptrs, bits, ref n, handles.SearchModeSubsystemPtr, NativeDirtyFlags.Search);
            AddWatch(ptrs, bits, ref n, handles.TopUINavWidgetPtr, NativeDirtyFlags.Widget);
            if (handles.HandCardsWidgetPtr != 0 && handles.HandCardsWidgetPtr != handles.TopUINavWidgetPtr)
            {
                AddWatch(ptrs, bits, ref n, handles.HandCardsWidgetPtr, NativeDirtyFlags.Widget);
            }
            AddWatch(ptrs, bits, ref n, coinPtr, NativeDirtyFlags.CoinFlip);
            _native.SetWatchObjects(ptrs.Slice(0, n), bits.Slice(0, n));
        }

        private static void AddWatch(Span<ulong> ptrs, Span<int> bits, ref int n, ulong p, int bit)
        {
            if (p != 0 && n < ptrs.Length)
            {
                ptrs[n] = p;
                bits[n] = bit;
                n++;
            }
        }

        /// <summary>
        /// Decides whether to snipe Front (0..5 / 15..17: Opening Player-First or Heaven Water -3°)
        /// or Back (6..14: Hell Hellspirytus +9°) on a live WB_CoinFlip_C / WB_PaperFlipbook_C QTE.
        /// </summary>
        public static bool DecideCoinFlipWantFront(LiveSnapshot snap, CoinFlipQteHandle qte)
        {
            if (!qte.IsHeavenOrHellQte)
            {
                // Opening coin flip: Front wins first turn for Player.
                return true;
            }

            // Heaven or Hell (GA_SkillEffect_SelectGlass_ChangeDrinkByCoinflip):
            // Front (0..5 or 15..17) = DA_Drink_0030 Water (-3°)
            // Back  (6..14)          = DA_Drink_0040 Hellspirytus (+9°)
            TacticalObjective obj = snap.EndingPlan is { IsActive: true } ? snap.EndingPlan.Objective : TacticalObjective.WinNormal;
            bool demonsDecree =
                string.Equals(snap.ActiveRule.RuleId, "demons_decree", StringComparison.OrdinalIgnoreCase) ||
                snap.ComboRules.Any(r => string.Equals(r.RuleId, "demons_decree", StringComparison.OrdinalIgnoreCase));
            return HeavenOrHellTrickRule.AimForWater(snap.PlayerDrunk, snap.PlayerCap, snap.FemmeDrunk,
                snap.FemmeCap, demonsDecree, obj, snap.OverkillMargin);
        }

        public void NotifyHumanTakeover(string reasonZh)
        {
            if (!_config.IsAutopilotMode || !_config.AllowAutopilotInput) return;
            _room = null;
            ClearToast();
            _humanTakeoverPaused = true;
            _humanTakeoverReasonZh = reasonZh;
            _pendingTrickTarget = null;
            _status = AutopilotStatusId.PausedHuman;
            _detailZh = $"{reasonZh}，进程内托管已挂起（按 {_config.EmergencyStopHotkey} 可恢复）";
            ResetStallTracker();
        }

        public AutopilotStatusId ToggleEmergencyStop()
        {
            _room = null;
            ClearToast();
            _lastActionUtc = DateTime.MinValue;
            _pendingTrickTarget = null;
            if (_humanTakeoverPaused || _status is AutopilotStatusId.Stopped or AutopilotStatusId.Degraded)
            {
                _humanTakeoverPaused = false;
                _humanTakeoverReasonZh = null;
                ClearVisualRescue();
                ResetStallTracker();
                _status = _config.IsAutopilotMode && _config.AllowAutopilotInput ? AutopilotStatusId.Running : AutopilotStatusId.Idle;
                _detailZh = $"热键 {_config.EmergencyStopHotkey} 已恢复进程内原生托管";
            }
            else
            {
                _humanTakeoverPaused = true;
                _humanTakeoverReasonZh = $"热键 {_config.EmergencyStopHotkey} 一键急停";
                ClearVisualRescue();
                ResetStallTracker();
                _status = AutopilotStatusId.PausedHuman;
                _detailZh = $"热键 {_config.EmergencyStopHotkey} 已急停进程内原生托管并恢复原速";
            }
            return _status;
        }

        public void DegradeToAdvisor(string reasonZh)
        {
            ClearVisualRescue();
            ClearPendingDecision();
            _pendingTrickTarget = null;
            ResetStallTracker();
            _status = AutopilotStatusId.Degraded;
            _detailZh = $"L3 降级为参谋观战：{reasonZh}";
        }

        public void TripCircuitBreaker(string reasonZh)
        {
            ClearVisualRescue();
            ClearPendingDecision();
            _pendingTrickTarget = null;
            ResetStallTracker();
            _status = AutopilotStatusId.Stopped;
            SyncTimeDilation(1.0f, _utcNow());
            _detailZh = $"L4 安全熔断已停机：{reasonZh}";
        }

        public DecisionAck SubmitPetDecision(string turnToken, string actionId, LiveSnapshot currentSnap)
        {
            if (_pendingDecision == null || !string.Equals(_pendingDecision.TurnToken, turnToken, StringComparison.Ordinal))
            {
                return new DecisionAck(turnToken, actionId, false, "动作令牌已过期或当前没有待拍板的桌宠回合");
            }
            actionId = AutopilotGuardrails.CanonicalActionId(actionId);
            LegalActionOption? match = _pendingDecision.LegalActions.FirstOrDefault(a =>
                string.Equals(a.ActionId, actionId, StringComparison.OrdinalIgnoreCase));
            if (match == null)
            {
                string allowed = string.Join(", ", _pendingDecision.LegalActions.Select(a => a.ActionId));
                return new DecisionAck(turnToken, actionId, false, $"非法动作 '{actionId}'，当前合法选项: {allowed}");
            }

            if (match.ActionId is "rule:accept" or "rule:reroll" &&
                (currentSnap.NativeHandles is not { } handles ||
                 BuildDecisionContext(currentSnap, handles)?.DecisionKey != _pendingDecision.DecisionKey))
            {
                return new DecisionAck(turnToken, match.ActionId, false, "梵诡提议或可用按钮已变化，请重新选择");
            }
            GuardrailCheckResult redline = AutopilotGuardrails.CheckIrreversibleRedlines(currentSnap, _config, proposedActionId: match.ActionId);
            if (!redline.Allowed)
            {
                return new DecisionAck(turnToken, match.ActionId, false, redline.ReasonZh);
            }

            _approvedDecisionKey = _pendingDecision.DecisionKey;
            _approvedActionId = match.ActionId;
            _pendingDecision = null;
            ResetStallTracker();
            return new DecisionAck(turnToken, match.ActionId, true, $"已收到桌宠拍板「{match.LabelZh}」，准备进程内原生直调执行");
        }

        public RescueCommandResult ExecuteRescueCommand(
            LiveSnapshot snap,
            int gamePid,
            string action,
            string? rescueToken,
            string? keyName,
            int? durationMs,
            double? deltaYaw,
            double? deltaPitch,
            double? nx,
            double? ny,
            bool showGrid,
            string? reasonZh)
        {
            string normAction = (action ?? string.Empty).Trim().ToLowerInvariant();
            int maxSteps = _config.SafeMaxRescueSteps;

            if (normAction == "capture")
            {
                return new RescueCommandResult(true, "capture", _activeRescueToken, _status.ToProtocolId(),
                    "已允许只读截取游戏窗口画面", _rescueStepsUsed, maxSteps, true, showGrid);
            }

            if (normAction == "give_up_to_human")
            {
                string msg = string.IsNullOrWhiteSpace(reasonZh) ? "模型主动请求真人接管" : reasonZh;
                TripCircuitBreaker(msg);
                return new RescueCommandResult(true, "give_up_to_human", null, _status.ToProtocolId(),
                    _detailZh, _rescueStepsUsed, maxSteps, false, false);
            }

            GuardrailCheckResult auth = AutopilotGuardrails.CheckHardwareAuth(_config, requireAutopilotMode: false);
            if (!auth.Allowed)
            {
                return FailRescue(normAction, auth.ReasonZh, maxSteps);
            }

            GuardrailCheckResult pause = AutopilotGuardrails.CheckPauseState(_humanTakeoverPaused, _humanTakeoverReasonZh, _config);
            if (!pause.Allowed)
            {
                return FailRescue(normAction, pause.ReasonZh, maxSteps);
            }

            if (_rescueStepsUsed >= maxSteps)
            {
                TripCircuitBreaker($"视觉救场步数达到上限({maxSteps}步)仍未脱困");
                return FailRescue(normAction, _detailZh, maxSteps);
            }

            ActuatorKey parsedKey = default;
            if (normAction == "press_key" && !ActuatorKeyParser.TryParse(keyName, out parsedKey))
            {
                return FailRescue(normAction, $"不支持的救场按键 '{keyName}'", maxSteps);
            }

            GuardrailCheckResult redline = AutopilotGuardrails.CheckIrreversibleRedlines(
                snap,
                _config,
                rescueAction: normAction,
                rescueKey: normAction == "press_key" ? parsedKey : null);
            if (!redline.Allowed)
            {
                if (redline.SuggestedStatus == AutopilotStatusId.Stopped) TripCircuitBreaker(redline.ReasonZh);
                return FailRescue(normAction, redline.ReasonZh, maxSteps);
            }

            // Translate safe native rescue primitives (Enter/Space -> SendNextInputEvent or SimulateSelect; Tab -> SimulateReturn)
            NativeActionHandles? h = snap.NativeHandles;
            bool ok = false;
            string desc = "进程内原生救场";
            if (normAction == "press_key" && h != null)
            {
                if (parsedKey == ActuatorKey.Tab && h.UINavPcPtr != 0)
                {
                    ok = _native.SimulateUINavReturn(h.UINavPcPtr);
                    desc = "已原生触发 SimulateReturn(取消/返回)";
                }
                else if (parsedKey is ActuatorKey.Enter or ActuatorKey.Space)
                {
                    if (h.UINavPcPtr != 0 && h.TopUINavWidgetPtr != 0)
                    {
                        ulong comp = h.ChoiceButtonCompPtrs?.FirstOrDefault() ?? h.HandChoiceLeftCompPtr;
                        ok = comp != 0
                            ? _native.ClickUINavComponent(h.UINavPcPtr, h.TopUINavWidgetPtr, comp)
                            : _native.SendNextInputEvent(h.PlayerActorPtr != 0 ? h.PlayerActorPtr : h.MainGameSubsystemPtr, h.PlayerActorPtr != 0);
                        desc = "已原生确认当前交互";
                    }
                    else if (h.PlayerActorPtr != 0 || h.MainGameSubsystemPtr != 0)
                    {
                        ok = _native.SendNextInputEvent(h.PlayerActorPtr != 0 ? h.PlayerActorPtr : h.MainGameSubsystemPtr, h.PlayerActorPtr != 0);
                        desc = "已原生发送 Next 推进事件";
                    }
                }
            }

            if (!ok)
            {
                return FailRescue(normAction, $"进程内救场动作 '{normAction}' 当前无可用原生目标，请交回真人处理", maxSteps);
            }

            _rescueStepsUsed++;
            _lastRescueActionUtc = _utcNow();
            _lastActionUtc = _lastRescueActionUtc;
            return new RescueCommandResult(true, normAction, _activeRescueToken, _status.ToProtocolId(),
                $"{desc}（救场步数 {_rescueStepsUsed}/{maxSteps}）", _rescueStepsUsed, maxSteps, true, showGrid);
        }

        /// <summary>
        /// Strictly runs on UE 5.8 GameThread inside UGameViewportClient::Tick!
        /// Executes at most ONE native state-changing call per tick; background-safe (zero foreground lock).
        /// </summary>
        public SupervisorTickOutput Tick(LiveSnapshot snap, int gamePid) => TickWithDirtyFlags(snap, gamePid, dirtyFlags: 0);

        public SupervisorTickOutput TickWithDirtyFlags(LiveSnapshot snap, int gamePid, int dirtyFlags)
        {
            // Invalidate the outstanding request on any intervening modal, animation,
            // pause, QTE, missing context or non-table tick, even within the same turn.
            _tableVisited = false;
            var output = TickCore(snap, gamePid, dirtyFlags);
            if (!_tableVisited) _table = null;
            return output;
        }

        private SupervisorTickOutput TickCore(LiveSnapshot snap, int gamePid, int dirtyFlags)
        {
            AutopilotStatusId prevStatus = _status;
            DateTime now = _utcNow();
            _activeTickDirtyFlags = dirtyFlags;

            // A missing widget is transient. Only a confirmed phase change ends the wait early within a turn.
            if (_pendingDuel is { } duel && (!snap.InMatch || duel.Level != snap.GameLevel ||
                duel.Round != snap.Round || duel.Turn != snap.Turn ||
                (snap.NativeHandles is { } current && IsPlayerGlassPhase(current)) ||
                (now - duel.SentUtc).TotalMilliseconds >= DuelTransitionTimeoutMs))
            {
                _pendingDuel = null;
            }

            // Stage 3: Keep C++ ProcessEvent lock-free watchlist synchronized even in watch/advisor mode for 0ms telemetry.
            SyncProcessEventWatchlist(snap.NativeHandles);

            if ((dirtyFlags & NativeDirtyFlags.Sniped) != 0 && !string.IsNullOrEmpty(_armedCoinFlipSig))
            {
                _firedCoinFlipSig = _armedCoinFlipSig;
            }

            // Degraded / Stopped stay locked until user resumes
            if (_status is AutopilotStatusId.Degraded or AutopilotStatusId.Stopped)
            {
                DisarmCoinFlipIfArmed();
                SyncTimeDilation(1.0f, now);
                return BuildTickOutput(prevStatus, highPriority: false);
            }

            // Guardrail #1: Dual-lock hardware/automation authorization
            GuardrailCheckResult auth = AutopilotGuardrails.CheckHardwareAuth(_config, requireAutopilotMode: true);
            if (!auth.Allowed)
            {
                DisarmCoinFlipIfArmed();
                SyncTimeDilation(1.0f, now);
                _status = AutopilotStatusId.Idle;
                _detailZh = auth.ReasonZh;
                ClearPendingDecision();
                _pendingTrickTarget = null;
                return BuildTickOutput(prevStatus, highPriority: false);
            }

            // Guardrail #3: Pause / emergency stop
            GuardrailCheckResult pause = AutopilotGuardrails.CheckPauseState(_humanTakeoverPaused, _humanTakeoverReasonZh, _config);
            if (!pause.Allowed)
            {
                DisarmCoinFlipIfArmed();
                SyncTimeDilation(1.0f, now);
                _status = AutopilotStatusId.PausedHuman;
                _detailZh = pause.ReasonZh;
                _pendingTrickTarget = null;
                return BuildTickOutput(prevStatus, highPriority: prevStatus != AutopilotStatusId.PausedHuman);
            }

            NativeActionHandles? handles = snap.NativeHandles;

            // Guardrail #5a: SettingConfirmDialog permanent hard block
            if (snap.UiFocus is { IsDangerSaveResetModal: true } || snap.UiFocus is { IsSettingConfirmModalOpen: true })
            {
                DisarmCoinFlipIfArmed();
                TripCircuitBreaker("检测到系统设置/重置确认弹窗(SettingConfirmDialog)，第5道安全护栏已硬熔断");
                return BuildTickOutput(prevStatus, highPriority: true);
            }

            // Guardrail #5b: Accidental GameMenuWidget -> safely invoke native SimulateUINavReturn instead of sending Escape
            if (snap.UiFocus is { IsGameMenuOpen: true })
            {
                DisarmCoinFlipIfArmed();
                SyncTimeDilation(1.0f, now);
                if (_config.TableH3 && _config.RouteH3)
                {
                    // The user may be pausing to rearrange their desktop.
                    // Never dismiss the player's own menu in the managed run.
                    _status=AutopilotStatusId.PausedHuman;
                    _detailZh="游戏菜单已打开，关闭菜单后继续";
                    return BuildTickOutput(prevStatus,prevStatus!=_status);
                }
                if (handles is { UINavPcPtr: > 0 })
                {
                    return ExecuteNativeActionWithStallGuard(
                        prevStatus,
                        snap,
                        now,
                        "NATIVE|CLOSE_MENU",
                        () => _native.SimulateUINavReturn(handles.UINavPcPtr),
                        "原生退出系统菜单(SimulateReturn)");
                }
                _status = AutopilotStatusId.PausedHuman;
                _detailZh = "检测到系统菜单已打开，暂挂托管";
                return BuildTickOutput(prevStatus, highPriority: true);
            }

            // Active L2 Visual Rescue recovery check
            if (_status == AutopilotStatusId.VisualRescue)
            {
                DisarmCoinFlipIfArmed();
                SyncTimeDilation(1.0f, now);
                string curSig = BuildProgressSignature(snap);
                if ((now - _lastRescueActionUtc).TotalMilliseconds >= 450 &&
                    !string.IsNullOrEmpty(_rescueStalledSig) &&
                    curSig != _rescueStalledSig)
                {
                    ClearVisualRescue();
                    ResetStallTracker();
                    _status = AutopilotStatusId.Running;
                    _detailZh = "救场成功，画面恢复推进，重回进程内原生托管";
                    return BuildTickOutput(prevStatus, highPriority: true);
                }
                return BuildTickOutput(prevStatus, highPriority: false);
            }

            if (handles == null)
            {
                SyncTimeDilation(1.0f, now);
                DisarmCoinFlipIfArmed();
                _status = AutopilotStatusId.Running;
                _detailZh = "等待进程内 UE 5.8 句柄绑定";
                return BuildTickOutput(prevStatus, highPriority: false);
            }

            ObserveSettlement(snap, handles, now);
            if (_duelCalls != 0 && (!snap.InMatch || IsPlayerGlassPhase(handles) ||
                (_duelHand.Level, _duelHand.Round, _duelHand.Turn) != (snap.GameLevel, snap.Round, snap.Turn)))
                ResetDuelCalls();
            if (_pendingRuleChange is { } change &&
                ((change.Level, change.Round, change.Turn) != (snap.GameLevel, snap.Round, snap.Turn) ||
                 snap.Phase is "trick_and_drink" or "bottle_rack_setup" or "round_settling" or "bar_exploration"))
                _pendingRuleChange = null;

            // The ability can start before its widget, Counter or ASC is readable.
            // DialogueVisible alone is also set on ordinary interactive table turns.
            string? activeTargetedSkillRuleId = ResolveTargetedSkillRuleId(handles.ActiveSkillSelectGlassClass);
            bool coinWindow = handles.CoinFlipAbilityActive || handles.CoinFlipQte != null ||
                handles.ActiveMainGameStateClass?.Contains("CoinFlip", StringComparison.OrdinalIgnoreCase) == true ||
                activeTargetedSkillRuleId == "heaven_or_hell" ||
                _pendingTrickTarget?.RuleId == "heaven_or_hell" ||
                (_pendingCoin is { } coin && coin.Round == snap.Round && coin.Turn == snap.Turn);
            bool safeUi = snap.UiFocus is { ChoiceCount: 0, IsDifficultySelectOpen: false, WaitingInputCooldown: false } ui &&
                ui.ActiveWidgetClass?.Contains("Setting", StringComparison.OrdinalIgnoreCase) != true &&
                ui.ActiveSubWidgetClass?.Contains("Setting", StringComparison.OrdinalIgnoreCase) != true;
            bool canFastForward = _config.IsSolverAutopilotMode && snap.ProcessFound && safeUi && !coinWindow;
            bool speedAllowed = canFastForward && snap.InMatch && snap.Exploration == null && !handles.IsSearchEventScene &&
                snap.Phase is "trick_and_drink" or "bottle_rack_setup" or "femme_rule_reveal" or "round_settling";
            SyncTimeDilation(speedAllowed ? _config.SafeTimeDilation : 1.0f, now);

            // Stage 3 Priority: 60fps frame-exact CoinFlip / Heaven-or-Hell QTE sniping!
            // MUST run BEFORE WaitingRevealAnimation check because Heaven-or-Hell arms WaitingRevealAnimation while QTE is spinning.
            // Verified via UBCS_AbilityTask_WaitNextInput::Activate (0x144d464f0): BOTH GA_MainGameState_CoinFlip and
            // GA_SkillEffect_SelectGlass_ChangeDrinkByCoinflip bind TAG_Bacchus_Input_Next onto their owning ASC (DirectorAscPtr),
            // NOT ABCS_Player! Temporarily clamp TimeDilation=1.0x during active QTE so high-speed auto-grind never skips past a 9-frame window.
            if (handles.CoinFlipQte is { PaperFlipbookWidgetPtr: > 0, CounterOffset: >= 0 } qte)
            {
                ulong ascTarget = qte.OwnerAscPtr != 0
                    ? qte.OwnerAscPtr
                    : (handles.DirectorAscPtr != 0
                        ? handles.DirectorAscPtr
                        : (handles.PlayerActorPtr != 0 ? handles.PlayerActorPtr : handles.MainGameSubsystemPtr));
                bool isActor = qte.OwnerAscPtr == 0 && handles.DirectorAscPtr == 0 && handles.PlayerActorPtr != 0;
                if (ascTarget != 0)
                {
                    return HandleCoinFlipQte(prevStatus, snap, qte, ascTarget, isActor, now);
                }
            }
            else
            {
                DisarmCoinFlipIfArmed();
            }

            // Never advance an unskippable animation by elapsed time, or send
            // a global key to the next hand. Only the movie's own Skip widget
            // can receive this request, once per live owner/button pair.
            if (canFastForward && TrySkipSoulMovie(prevStatus,snap,handles,now) is { } reward)
                return reward;
            if (_config.EnableBattleSkip && _config.TableH3 && canFastForward && snap.InMatch &&
                snap.Phase == "trick_and_drink" && snap.CurrentActor == "player" &&
                snap is { Exploration:null, IsDiscardMode:false, PlayerBusted:false, FemmeBusted:false } &&
                snap.UiFocus is { ActiveWidgetClass:null, ActiveSubWidgetClass:null, HandChoiceSide:null,
                    DialogueWaitingForNext:false, IsSettingConfirmModalOpen:false, IsGameMenuOpen:false,
                    IsDangerSaveResetModal:false } &&
                handles is { TopUINavWidgetPtr:0, HandChoiceLeftCompPtr:0, HandChoiceRightCompPtr:0,
                    ActiveMainGameStateClass:"GA_MainGameState_SelectTrickCard_C",
                    IsSearchEventScene:false, HandCardsDiscardMode:false,
                    BattleMovie:{ Kind:"trick", Owner:>0, Button:>0, Available:true, Pressed:false } movie } &&
                handles.ChoiceButtonCompPtrs is not {Count:>0} &&
                _skippedBattle != (snap.Round,snap.Turn,movie.Owner,movie.Button) &&
                (now-_lastActionUtc).TotalMilliseconds>=MinNativeActionIntervalMs &&
                AutopilotGuardrails.CheckIrreversibleRedlines(snap,_config,proposedActionId:"animation:skip").Allowed)
            {
                _skippedBattle=(snap.Round,snap.Turn,movie.Owner,movie.Button);
                int skipResult=_native.RequestBattleMovieSkip(movie.Owner);
                _native.Log(skipResult>0?0:1,$"[L6] battle movie Skip rc={skipResult} r={snap.Round} t={snap.Turn}");
                _lastActionUtc=now;
                _status=AutopilotStatusId.Running;
                _detailZh=skipResult>0?"已点本次出牌动画的跳过，等待关闭":"跳过按钮未接受，等待动画自然结束";
                return BuildTickOutput(prevStatus,false,executedSummary:skipResult>0?_detailZh:null);
            }
            // Guardrail #4: Animation wait (note: in-process SimulateSelect does NOT need UINav keyboard cooldown!)
            if (snap.WaitingRevealAnimation)
            {
                // Coin targeting is always at 1x. Only finish the original
                // bound cup selection while both coin widgets are absent.
                if (_pendingTrickTarget is {Origin:not null} pending &&
                    (canFastForward || (pending.RuleId=="heaven_or_hell" && _config.IsSolverAutopilotMode &&
                        snap.ProcessFound && safeUi)) && ReadyForPendingTarget(snap, handles, pending, now))
                    return ConfirmPendingGlass(prevStatus, snap, handles, now, pending, pending.Origin.Glass);
                _status = AutopilotStatusId.Running;
                _detailZh = "酒诡/翻杯动画结算中，暂缓原生直调";
                return BuildTickOutput(prevStatus, highPriority: false);
            }

            bool controlledBar = _config.IsSolverAutopilotMode && !snap.InMatch && snap.Phase == "bar_exploration" &&
                snap.Exploration != null && handles.SearchPlayerPossessed;
            bool settling = snap.InMatch && snap.Phase == "round_settling" &&
                handles.ActiveMainGameStateClass is "GA_MainGameState_BustBartender_C" or
                    "GA_MainGameState_BustPlayer_C" or "GA_MainGameState_BustBoth_C";
            bool story = _config.IsSolverAutopilotMode && snap.Story is { Challenge: false, InStory: true };
            bool pickup = _config.IsSolverAutopilotMode && snap.Story is { Challenge: false } st &&
                (st.Scripts.Any(c => c.Command == "BCS_ChobiCommand_WaitPickKeyItems") ||
                 (settling && st.Registered.Any(a => a.Key != null)));
            // A modal can retain the previous caption for its entire lifetime. Resolve
            // it before comic/reveal or the soul preview, including while OK is loading.
            if (snap.UiFocus is { } modal &&
                (InfoDialog.For(modal.ActiveWidgetClass) != null || InfoDialog.For(modal.ActiveSubWidgetClass) != null))
                return ConfirmDialog(prevStatus, snap, handles, now, canFastForward && (controlledBar || settling || story || pickup));

            // WB_GameOver creates a second WB_Choise. Its right button restarts
            // or retries. Only leave via the verified left title button after a clear.
            if (story && snap.Story is { GrowthEnding: > 0 } growth)
            {
                _status = AutopilotStatusId.Running;
                _detailZh = "通关统计，等待标题画面按钮";
                if (canFastForward && growth.ClearedEnding == growth.GrowthEnding && growth.LeftText == "标题画面" &&
                    handles is { UINavPcPtr: > 0, TopUINavWidgetPtr: > 0, HandChoiceLeftCompPtr: > 0 } &&
                    handles.HandChoiceLeftCompPtr != handles.HandChoiceRightCompPtr &&
                    snap.UiFocus is { ActiveWidgetClass: "WB_Choise_C" or "WB_GameOver_C",
                        ActiveSubWidgetClass: null or "WB_Choise_C", ActorSelectionEnabled: false,
                        DialogueWaitingForNext: false } endUi &&
                    (endUi.ActiveSubWidgetClass ?? endUi.ActiveWidgetClass) == "WB_Choise_C" &&
                    AutopilotGuardrails.CheckIrreversibleRedlines(snap, _config, proposedActionId: "ending:title").Allowed)
                    return ExecuteNativeActionWithStallGuard(prevStatus, snap, now, $"TITLE|{growth.ClearedEnding}",
                        () => _native.ClickUINavComponent(handles.UINavPcPtr, handles.TopUINavWidgetPtr, handles.HandChoiceLeftCompPtr),
                        "通关后返回标题画面", oneShot: true);
                return BuildTickOutput(prevStatus, false);
            }

            if (HandleFamRoom(prevStatus, snap, handles, now, coinWindow) is { } roomTick)
                return roomTick;
            if (_config.RouteH3 && _config.IsSolverAutopilotMode &&
                HandleToastGlass(prevStatus, snap, handles, now, canFastForward) is { } toastTick)
                return toastTick;

            // The input listener for a key or a scripted glass can be live while
            // the combat ability is still BustBartender. It is never a table turn.
            if (_config.IsSolverAutopilotMode && snap.Story is { Challenge: false } scene &&
                (pickup || scene.Has("CS_EVENT_230_00") || scene.Nested == NestedStory.Final) &&
                snap.UiFocus is { ActorSelectionEnabled: true, ChoiceCount: 0 })
                return SelectStoryActor(prevStatus, snap, handles, scene, now, canFastForward);
            if (_config.TableH3 && _config.IsSolverAutopilotMode && snap.Phase == "femme_rule_reveal" &&
                snap.UiFocus is { ActiveWidgetClass: "WB_Choise_C", ChoiceCount: 0 } &&
                snap.RuleSuggestion is { } offer && snap.ActiveRule.RuleId == offer.PrimaryRule.RuleId &&
                _acceptedRule == (snap.GameLevel, snap.Round, snap.Turn, snap.ActiveRule.RuleId))
            {
                _status = AutopilotStatusId.Running;
                _detailZh = "梵诡已生效，等待提议窗口关闭";
                return BuildTickOutput(prevStatus, false);
            }

            // CurrentInteractingObject supplies ActiveSoulChoice before the question
            // and after payment. A real choice has a widget or bound controls.
            if ((controlledBar || story) && snap.UiFocus is { DialogueWaitingForNext: true, ActiveWidgetClass: null,
                ActiveSubWidgetClass: null, ChoiceCount: 0 } && handles.TopUINavWidgetPtr == 0)
                return AdvanceScript(prevStatus, snap, handles, now, canFastForward);

            // The first frame of a real choice can still be in UINav's input
            // cooldown. Wait for its existing Cortico decision, never send Next.
            if ((controlledBar || story) && snap.UiFocus is { WaitingInputCooldown: true } loading &&
                (loading.ActiveSubWidgetClass ?? loading.ActiveWidgetClass) is "WB_Choise_C" or "WB_ChoiseSimple_C")
            {
                _status = AutopilotStatusId.Running;
                _detailZh = "等待探索选项输入冷却结束";
                return BuildTickOutput(prevStatus, false);
            }

            // While a script owns the scene, an old bar pawn, caption or table
            // control can still be present. Never start radar/hand actions here.
            if (story && snap.UiFocus is { ChoiceCount: 0 } && !handles.HandCardsDiscardMode &&
                snap.Story is { } cutscene && (cutscene.IsFinal || cutscene.Has("CS_EVENT_110_00") ||
                    cutscene.Has("CS_EVENT_GoddessFragment_00") || cutscene.Has("CS_EVENT_120_00") ||
                    cutscene.Has("CS_EVENT_200_00") || cutscene.Has("CS_EVENT_220_00")))
            {
                _status = AutopilotStatusId.Running;
                _detailZh = "等待剧情 " + string.Join("/", cutscene.Scripts.Select(c => $"{c.Asset} {c.Command}"));
                return BuildTickOutput(prevStatus, false);
            }

            // Case 0: Optional comic/cutscene fast-skip (only when EnableFastSkip == true)
            if (canFastForward && _config.EnableFastSkip &&
                (!controlledBar || (handles.TopUINavWidgetPtr == 0 &&
                    snap.UiFocus is { ActiveWidgetClass: null, ActiveSubWidgetClass: null, HandChoiceSide: null })) &&
                handles.ComicSkipSubsystemPtr != 0 && (!snap.InMatch || handles.IsSearchEventScene) &&
                (now - _lastActionUtc).TotalMilliseconds >= MinNativeActionIntervalMs &&
                (now - _lastSkipRequestUtc).TotalMilliseconds >= MinNativeActionIntervalMs)
            {
                _lastSkipRequestUtc = now;
                if (_native.RequestComicSkip(handles.ComicSkipSubsystemPtr))
                {
                    _lastActionUtc = now;
                    _status = AutopilotStatusId.Running;
                    _detailZh = "已原生跳过可跳过漫画/过场(RequestSkip)";
                    return BuildTickOutput(prevStatus, highPriority: false, executedSummary: _detailZh);
                }
            }

            // Guard: Authoritative non-interactive MainGameState animation / opponent turns (NEVER click cups or cards!)
            // Exception: HandCardsDiscardMode (bDiscardMode=true) can open during DrawCard / round transition and MUST be handled!
            if (IsNonInteractiveMainGameState(handles.ActiveMainGameStateClass) &&
                !handles.HandCardsDiscardMode &&
                activeTargetedSkillRuleId == null &&
                snap.UiFocus?.ChoiceCount is null or 0 &&
                handles.HandChoiceLeftCompPtr == 0 &&
                handles.HandChoiceRightCompPtr == 0)
            {
                _status = AutopilotStatusId.Running;
                // At chapter entry GA_Start retains the locked table while
                // CS_Battle_Start explicitly waits for its final line (§444).
                // Only Next is legal here. A plain animation remains idle.
                bool opening = _config.TableH3 && _config.IsSolverAutopilotMode &&
                    snap is { InMatch:true, GameLevel:>=2 and <=4, Round:>1, Turn:0,
                        Phase:"bottle_rack_setup", CurrentActor:"player", PlayerBusted:false, FemmeBusted:false,
                        RackPreview:null, Exploration:null, IsDiscardMode:false,
                        UiFocus:{DialogueVisible:true, DialogueWaitingForNext:true, DialogueRequestId:>0,
                            ActiveWidgetClass:null, ActiveSubWidgetClass:null, ActorSelectionEnabled:false},
                        Story:{Challenge:false, DirectorEvent:false, LevelAdvanced:true, Wins:0, Registered:[],
                            RunEndings:[], Scripts:[{Asset:"CS_Battle_Start", Command:"BCS_ChobiCommand_Dialogue",
                                Ptr:>0, Instance:>0}]} } &&
                    handles is {ActiveMainGameStateClass:"GA_MainGameState_Start_C", ActiveMainGameStatePhase:0,
                        TopUINavWidgetPtr:0, SearchPlayerPossessed:false, IsSearchEventScene:false,
                        CurrentInteractingObjectPtr:0, HandCardsWidgetPtr:0, DuelButtonCompPtr:0} &&
                    _pendingTrickTarget == null && canFastForward &&
                    AutopilotGuardrails.CheckIrreversibleRedlines(snap,_config,proposedActionId:"story:next").Allowed;
                if (opening || (settling && snap.UiFocus is { DialogueWaitingForNext: true }))
                    return AdvanceScript(prevStatus, snap, handles, now, canFastForward);

                _detailZh = $"等待动画/对手阶段({handles.ActiveMainGameStateClass})";
                return BuildTickOutput(prevStatus, highPriority: false);
            }

            // Case 1: Two-step trick card target cup completion (4 targeted GA_SkillEffect_SelectGlass_* abilities or armed _pendingTrickTarget)
            if (_pendingTrickTarget != null)
            {
                bool activeMatchesPending = activeTargetedSkillRuleId != null &&
                                            string.Equals(activeTargetedSkillRuleId, _pendingTrickTarget.RuleId, StringComparison.OrdinalIgnoreCase);
                bool activeMismatchesPending = activeTargetedSkillRuleId != null && !activeMatchesPending;
                bool expired = !activeMatchesPending &&
                               (now - _pendingTrickTarget.ArmedUtc).TotalMilliseconds > PendingTargetCupTimeoutMs;
                if (_pendingTrickTarget.Round != snap.Round ||
                    _pendingTrickTarget.Turn != snap.Turn ||
                    activeMismatchesPending ||
                    expired)
                {
                    _pendingTrickTarget = null;
                }
                else
                {
                    int curCount = snap.PlayerTricks.Count(t => !t.IsPassive && string.Equals(t.RuleId, _pendingTrickTarget.RuleId, StringComparison.OrdinalIgnoreCase));
                    bool cardActivated = activeMatchesPending ||
                                         curCount < _pendingTrickTarget.PreCardCount ||
                                         (now - _pendingTrickTarget.ArmedUtc).TotalMilliseconds >= 260;
                    bool slotRegistered = handles.RegisteredCupSlots == null ||
                                          handles.RegisteredCupSlots.Contains(_pendingTrickTarget.TargetCupSlot);
                    if (cardActivated &&
                        slotRegistered &&
                        snap.UiFocus?.ActorSelectionEnabled == true &&
                        handles.ActorSelectionSubsystemPtr != 0 &&
                        handles.CupSlotActorPtrs != null &&
                        handles.CupSlotActorPtrs.TryGetValue(_pendingTrickTarget.TargetCupSlot, out ulong targetCupPtr) &&
                        targetCupPtr != 0)
                    {
                        return ConfirmPendingGlass(prevStatus, snap, handles, now, _pendingTrickTarget, targetCupPtr);
                    }
                }
            }

            if (_pendingTrickTarget == null &&
                activeTargetedSkillRuleId != null &&
                _config.IsSolverAutopilotMode &&
                snap.UiFocus?.ActorSelectionEnabled == true &&
                handles.ActorSelectionSubsystemPtr != 0 &&
                handles.CupSlotActorPtrs != null)
            {
                int? solverSlot = PickSkillTargetGlassSlot(snap, handles, activeTargetedSkillRuleId, _config.CoinAim);
                if (solverSlot.HasValue &&
                    handles.CupSlotActorPtrs.TryGetValue(solverSlot.Value, out ulong skillCupPtr) &&
                    skillCupPtr != 0)
                {
                    int slot = solverSlot.Value;
                    return ExecuteNativeActionWithStallGuard(
                        prevStatus,
                        snap,
                        now,
                        $"SKILL_GLASS|{snap.Round}|{snap.Turn}|{activeTargetedSkillRuleId}@{slot}",
                        () => _native.SelectAndConfirmActor(handles.ActorSelectionSubsystemPtr, skillCupPtr),
                        $"酒诡选杯({activeTargetedSkillRuleId})直指{FormatCupPos(slot, snap.SlotLabels)}");
                }
            }

            // The same choice can remain bound while its coin/ownership update
            // changes the solver output. Do not send the opposite hand on that edge.
            if (controlledBar && handles.IsSoulHandChoice(snap.UiFocus) &&
                _submittedSoul == (handles.CurrentInteractingObjectPtr, handles.InteractingSpotId))
            {
                _status = AutopilotStatusId.Running;
                _detailZh = "已提交灵魂选择，等待窗口关闭";
                return BuildTickOutput(prevStatus, false);
            }

            // Case 2: Actionable decision context FIRST (Choices / Rack / FemmeRule / Soul / HandCards->Duel / PlayerSelectGlass / 3D Search Spots)
            // Note: Must run BEFORE non-branching DialogueVisible advance because WB_Choise_C & table turns often keep DialogueVisible=true!
            if (_config.IsSolverAutopilotMode && snap.InMatch)
            {
                // WB_Choise can bind both controls before it will accept either.
                // Let the panel finish opening before requesting or committing a choice.
                if (snap.UiFocus is { WaitingInputCooldown: true } cooling &&
                    (cooling.ActiveSubWidgetClass ?? cooling.ActiveWidgetClass) is "WB_Choise_C" or "WB_MainGame_BeforeStart_V2_C" &&
                    snap.Phase is "femme_rule_reveal" or "bottle_rack_setup" or "trick_and_drink")
                {
                    _status = AutopilotStatusId.Running;
                    _detailZh = "等待牌桌窗口输入冷却结束";
                    return BuildTickOutput(prevStatus, false);
                }
                if (_pendingRuleChange is { } pending && snap.Phase == "femme_rule_reveal" &&
                    WaitForRuleChange(prevStatus, snap, handles, pending, now) is { } waitChange)
                    return waitChange;
            }
            if (ClosingGlass(snap,handles,now))
            {
                _status=AutopilotStatusId.Running;
                _detailZh="已确认饮用，等待选杯界面关闭";
                return BuildTickOutput(prevStatus,false);
            }
            NativeDecisionContext? ctx = BuildDecisionContext(snap, handles, controlledBar ? false : null);
            // A stale caption must not hide the route planner or the ranked radar. Never
            // treat an open reward UI, an actual Next request or a running script as idle.
            if (controlledBar && ctx == null && canFastForward &&
                snap.Exploration is { ActiveSoulChoice: null } exp &&
                handles is { PlayerActorPtr: > 0, SearchModeSubsystemPtr: > 0, UINavPcPtr: > 0,
                    TopUINavWidgetPtr: 0, IsSearchEventScene: false, CurrentInteractingObjectPtr: 0,
                    HandChoiceLeftCompPtr: 0, HandChoiceRightCompPtr: 0, ActiveSkillSelectGlassClass: null } &&
                !IsInteractiveMainGameState(handles) &&
                snap.UiFocus is { DialogueWaitingForNext: false,
                    ActiveWidgetClass: null, ActiveSubWidgetClass: null, HandChoiceSide: null } barUi &&
                (!barUi.ActorSelectionEnabled || (EmptyBarSelector(snap,handles) && barUi.ChoiceCount==0 &&
                    snap.Story is { Scripts:[] })))
            {
                // The defeat pawn exists during the movie and level-up script, long
                // before input opens. A quiet camera or a stale caption is not proof.
                if (_lastInfo.Widget != 0 || snap.Story?.Has("CS_Search_StartFromLose") == true ||
                    snap.Story?.Has("CS_Search_DoorToBar") == true)
                {
                    _idleBar = default;
                    _status = AutopilotStatusId.Running;
                    _detailZh = "等待探索转场或升级窗口结束";
                    return BuildTickOutput(prevStatus, false);
                }
                int exitSpot = exp.IsWinSearch ? 13 : 15;
                bool exitAvailable = handles.ActiveSearchSpotIds?.Contains(exitSpot) == true;
                var idle = (handles.PlayerActorPtr, snap.Round, barUi.DialogueRequestId,
                    exitAvailable ? exitSpot : 0, exp.RemainingSearchCount);
                if (_idleBar != idle)
                {
                    _idleBar = idle;
                    _idleBarSince = now;
                }
                _status = AutopilotStatusId.Running;
                if (_waitingForStart || (now - _idleBarSince).TotalSeconds < (barUi.DialogueVisible ? 3 : 0.5))
                {
                    _detailZh = _waitingForStart ? "回桌剧情已开始，等待开局" : "等待探索场景稳定";
                    return BuildTickOutput(prevStatus, false);
                }
                if (_pendingSpot != 0 && ((now - _spotSentUtc).TotalSeconds < 6 || _spotAttempts >= 2))
                {
                    _detailZh = $"等待 Spot {_pendingSpot} 的交互结果";
                    if ((now - _spotSentUtc).TotalSeconds >= 6)
                    {
                        _native.Log(1, $"[L6] search unverified spot={_pendingSpot} attempts={_spotAttempts} sent={_spotSent}");
                        // A failed native precondition cannot charge coins or consume
                        // search count. Exclude only this target for the current bar.
                        // Never abandon an unverified dispatch or a planned ending.
                        if (_spotSent || _pendingSpot is 13 or 15 || snap.EndingPlan?.IsActive == true ||
                            _config.TargetEnding != "none")
                            return StopUnverified(prevStatus, now, $"Spot {_pendingSpot} 两次未见状态变化，暂停探索");
                        _detailZh = $"Spot {_pendingSpot} 两次拒绝交互，重新评估其它可选地点";
                        _unavailableSpots.Add(_pendingSpot);
                        ClearSpot();
                    }
                    return BuildTickOutput(prevStatus, false);
                }
                if (StartFamRoom(prevStatus, snap, handles, now) is { } roomStart) return roomStart;
                ctx = BuildDecisionContext(snap, handles, true, _visitedSpots);
                if ((_config.RouteH3 || ctx == null) && exp.RemainingSearchCount > 0 && exp.RadarEnabled &&
                    snap.PlayerCoins >= 0 && snap.EndingPlan?.IsActive != true && _config.TargetEnding == "none" &&
                    exitAvailable && (_pendingSpot == 0 || _pendingSpot == exitSpot))
                {
                    string exitId = $"search:spot_{exitSpot}";
                    string label = exp.IsWinSearch ? "和梵交谈" : "从厕所回到酒吧";
                    var leave = new LegalActionOption(exitId, label);
                    if (ctx == null)
                        ctx = new NativeDecisionContext($"EXIT|{snap.Round}|{exitSpot}", label, new[] {leave}, exitId);
                    else if (!ctx.LegalActions.Any(o => o.ActionId == exitId))
                        ctx = ctx with { LegalActions = ctx.LegalActions.Append(leave).ToArray() };
                }
                if (ctx == null)
                {
                    _detailZh = $"探索等待可用入口 (剩余={exp.RemainingSearchCount} 上次={_pendingSpot})";
                    return BuildTickOutput(prevStatus, false);
                }
            }
            else _idleBar = default;
            if (ctx == null)
            {
                // Case 3: Non-branching dialogue -> complete reveal, then dispatch Chobi Next
                // Strictly suppress during active interactive MainGameState phases or when HandCards/HandChoice is visible,
                // and enforce per-DialogueRequestId cooldown so dirty ProcessEvent edges never spam CompleteDialogueReveal.
                if (snap.UiFocus is { DialogueVisible: true, ChoiceCount: 0, DialogueRequestId: > 0 } &&
                    (snap.InMatch || (snap.Exploration != null && handles.TopUINavWidgetPtr == 0 &&
                        snap.UiFocus.ActiveWidgetClass == null && snap.UiFocus.ActiveSubWidgetClass == null &&
                        CanRunScript(snap, handles, canFastForward))) &&
                    handles.DialogueSubsystemPtr != 0 &&
                    handles.HandChoiceLeftCompPtr == 0 &&
                    handles.HandChoiceRightCompPtr == 0 &&
                    !IsInteractiveMainGameState(handles) &&
                    !(snap.InMatch && snap.Phase == "trick_and_drink" && snap.CurrentActor == "player" && snap.UiFocus.ActorSelectionEnabled))
                {
                    int reqId = snap.UiFocus.DialogueRequestId;
                    if (!snap.UiFocus.DialogueWaitingForNext)
                    {
                        if (reqId == _lastDialogueRevealReqId &&
                            (controlledBar || (now - _lastDialogueRevealUtc).TotalMilliseconds < 500))
                        {
                            _status = AutopilotStatusId.Running;
                            return BuildTickOutput(prevStatus, highPriority: false);
                        }
                        return ExecuteNativeActionWithStallGuard(
                            prevStatus,
                            snap,
                            now,
                            $"DLG_REVEAL|{reqId}",
                            () =>
                            {
                                _lastDialogueRevealReqId = reqId;
                                _lastDialogueRevealUtc = now;
                                return _native.CompleteDialogueReveal(handles.DialogueSubsystemPtr, reqId);
                            },
                            "原生快展当前台词(CompleteDialogueReveal)");
                    }

                    return AdvanceScript(prevStatus, snap, handles, now, canFastForward);
                }

                ClearPendingDecision();
                ResetStallTracker();
                _status = AutopilotStatusId.Running;
                _detailZh = snap.CurrentActor == "femme" ? "等待梵·醺儿行动" : $"进程内原生监听({snap.SceneLabel})";
                if (snap.InMatch && snap.CurrentActor == "player" && snap.Phase == "trick_and_drink" &&
                    snap.UiFocus?.ActiveWidgetClass == "WB_MainGame_BeforeStart_V2_C")
                    _detailZh = $"等待手牌绑定 阶段={handles.ActiveMainGameStateClass}/{handles.ActiveMainGameStatePhase}" +
                        $" 目标={handles.ActiveSkillSelectGlassClass ?? "-"} 顶层={handles.HandCardsWidgetPtr != 0 && handles.HandCardsWidgetPtr == handles.TopUINavWidgetPtr}" +
                        $" 对决={handles.DuelButtonCompPtr != 0} 弃牌={handles.HandCardsDiscardMode} 可点={handles.HandCardWidgets?.Count(c=>c.CanSelect && !c.IsFaceDown && c.ClickTargetPtr != 0) ?? 0}";
                return BuildTickOutput(prevStatus, highPriority: false);
            }

            // Cup motion and focus changes during the snap animation can change both decision and progress keys.
            if (ctx.IsHandCards && _pendingDuel.HasValue)
            {
                _status = AutopilotStatusId.Running;
                _detailZh = "已点击「对决」，等待进入选杯环节";
                return BuildTickOutput(prevStatus, highPriority: false);
            }
            if (ctx.IsHandCards && _config.IsSolverAutopilotMode &&
                CheckDuelProgress(prevStatus, snap, handles, now, canFastForward) is { } duelWait)
                return duelWait;

            if (_pendingDecision != null && _pendingDecision.DecisionKey != ctx.DecisionKey)
            {
                ClearPendingDecision();
            }
            if (_approvedDecisionKey != null && _approvedDecisionKey != ctx.DecisionKey)
            {
                _approvedDecisionKey = null;
                _approvedActionId = null;
            }

            // Dual-track arbitration: solver_autopilot vs pet_play (honoring wait_forever default)
            string? targetActionId;
            if (_config.IsSolverAutopilotMode)
            {
                targetActionId = ctx.DefaultActionId;
                if (_config.TableH3 && TableStage(snap, ctx) is { } stage)
                {
                    var wait = SelectTableAction(prevStatus, snap, handles, now, stage, ref ctx, out targetActionId);
                    if (wait != null) return wait;
                }
            }
            else
            {
                if (_approvedDecisionKey == ctx.DecisionKey && !string.IsNullOrEmpty(_approvedActionId))
                {
                    targetActionId = _approvedActionId;
                }
                else
                {
                    if (_pendingDecision == null)
                    {
                        string token = $"dgr_nat_{snap.Round}_{snap.Turn}_{snap.CupOrderEpoch}_{++_tokenSeq}";
                        _pendingDecision = new PendingDecisionRequest(
                            TurnToken: token,
                            DecisionKey: ctx.DecisionKey,
                            Phase: snap.Phase,
                            Round: snap.Round,
                            Turn: snap.Turn,
                            CupOrderEpoch: snap.CupOrderEpoch,
                            PromptZh: ctx.PromptZh,
                            LegalActions: ctx.LegalActions,
                            FallbackActionId: ctx.DefaultActionId,
                            WaitForever: _config.IsWaitForeverPolicy,
                            TimeoutMs: _config.IsWaitForeverPolicy ? 0 : Math.Max(3000, _config.PetDecisionTimeoutMs),
                            CreatedUtc: now);
                        _status = AutopilotStatusId.Running;
                        _detailZh = _config.IsWaitForeverPolicy
                            ? "进程内桌宠直玩：已下发决策请求，纯等桌宠拍板（后台安全）"
                            : $"进程内桌宠直玩：已下发决策请求，等待拍板（{_config.PetDecisionTimeoutMs / 1000}s 超时兜底）";
                        return new SupervisorTickOutput(
                            _status,
                            _detailZh,
                            StatusChanged: _status != prevStatus,
                            HighPriorityAlert: false,
                            NewDecisionRequest: _pendingDecision);
                    }

                    if (_config.IsWaitForeverPolicy)
                    {
                        _status = AutopilotStatusId.Running;
                        _detailZh = "进程内桌宠直玩：正在等待桌宠调用 dgr_act 拍板（不限时，不代打）";
                        return BuildTickOutput(prevStatus, highPriority: false);
                    }

                    double waitedMs = (now - _pendingDecision.CreatedUtc).TotalMilliseconds;
                    if (waitedMs < Math.Max(3000, _config.PetDecisionTimeoutMs))
                    {
                        _status = AutopilotStatusId.Running;
                        return BuildTickOutput(prevStatus, highPriority: false);
                    }

                    targetActionId = _pendingDecision.FallbackActionId ?? ctx.DefaultActionId;
                    _approvedDecisionKey = ctx.DecisionKey;
                    _approvedActionId = targetActionId;
                    _pendingDecision = null;
                }
            }

            if (string.IsNullOrEmpty(targetActionId))
            {
                _status = AutopilotStatusId.Running;
                _detailZh = "等待核实剧情选择文字，暂不点击";
                return BuildTickOutput(prevStatus, highPriority: false);
            }

            // Guardrail #5c: Ending redline check right before native call
            GuardrailCheckResult actionRedline = AutopilotGuardrails.CheckIrreversibleRedlines(snap, _config, proposedActionId: targetActionId);
            if (!actionRedline.Allowed)
            {
                SyncTimeDilation(1.0f, now);
                _status = actionRedline.SuggestedStatus ?? AutopilotStatusId.PausedHuman;
                _detailZh = actionRedline.ReasonZh;
                return BuildTickOutput(prevStatus, highPriority: true);
            }

            var result = ExecuteNativeDecision(prevStatus, snap, handles, now, ctx, targetActionId);
            if (_config.RouteH3 && result.ExecutedKeySummary != null)
            {
                if (targetActionId == "search:spot_13")
                {
                    ClearToast();
                    _toastPlan = _tableVisited && _table is {Toast:true,Choice.Source:"H3"} &&
                        snap.Exploration?.BarDrinkUsed == false ? (snap.GameLevel, snap.Round) : null;
                }
                else if (targetActionId == ToastOption(snap))
                {
                    _toastOwner = CurrentToastOwner(snap);
                    _waitingForStart = false;
                    ClearSpot();
                    _idleBar = default;
                }
            }
            if (_config.IsSolverAutopilotMode && targetActionId == "rule:reroll" &&
                result.ExecutedKeySummary != null && snap.RuleSuggestion is { } changing)
                _pendingRuleChange = new(snap.GameLevel, snap.Round, snap.Turn, snap.PlayerCoins, changing,
                    now, (_pendingRuleChange?.Attempts ?? 0) + 1);
            if (targetActionId == "rule:accept" && result.ExecutedKeySummary != null && snap.RuleSuggestion is { } accepted)
            {
                _pendingRuleChange = null;
                _acceptedRule = (snap.GameLevel, snap.Round, snap.Turn, accepted.PrimaryRule.RuleId);
            }
            if (_tableVisited && _table?.Choice is { } choice)
            {
                result = result with {
                    TableResult = _table.Announced ? null : choice,
                    TableDispatch = result.ExecutedKeySummary == null ? null : choice
                };
                _table.Announced = true;
            }
            return result;
        }

        private SupervisorTickOutput ExecuteNativeDecision(
            AutopilotStatusId prevStatus,
            LiveSnapshot snap,
            NativeActionHandles handles,
            DateTime now,
            NativeDecisionContext ctx,
            string actionId)
        {
            string actionKey = $"{ctx.DecisionKey}|{actionId}";

            // 1. ChoiceListWidget (Dialogue branch / Ending branch / Multi-option modal)
            if (actionId.StartsWith("choice:", StringComparison.OrdinalIgnoreCase) &&
                int.TryParse(actionId.Substring("choice:".Length), out int choiceIdx))
            {
                if (handles.UINavPcPtr == 0 || handles.TopUINavWidgetPtr == 0 ||
                    handles.ChoiceButtonCompPtrs == null || choiceIdx < 0 || choiceIdx >= handles.ChoiceButtonCompPtrs.Count)
                {
                    return HandleStallOrEscalate(prevStatus, snap, now, "missing_choice_handle", $"未找到选项#{choiceIdx + 1}原生控件句柄");
                }
                ulong btnPtr = handles.ChoiceButtonCompPtrs[choiceIdx];
                return ExecuteNativeActionWithStallGuard(
                    prevStatus, snap, now, actionKey,
                    () => _native.ClickUINavComponent(handles.UINavPcPtr, handles.TopUINavWidgetPtr, btnPtr),
                    $"原生点击选项#{choiceIdx + 1}「{ResolveActionLabel(ctx, actionId)}」", oneShot: true);
            }

            // 2. HandChoiceWidget (WB_Choise_C: verified live on Lv.3 R10 -> NavButtonLeft (+0x568) = "更改"/Reroll, NavButtonRight (+0x570) = "就是它了"/Confirm)
            if (actionId is "rack:confirm" or "rack:reroll" or "rule:accept" or "rule:reroll")
            {
                bool isRight = actionId is "rack:confirm" or "rule:accept";
                ulong btnPtr = isRight ? handles.HandChoiceRightCompPtr : handles.HandChoiceLeftCompPtr;
                if (handles.UINavPcPtr == 0 || handles.TopUINavWidgetPtr == 0 || btnPtr == 0)
                {
                    return HandleStallOrEscalate(prevStatus, snap, now, "missing_handchoice_handle", "未找到二选一原生按钮句柄");
                }
                return ExecuteNativeActionWithStallGuard(
                    prevStatus, snap, now, actionKey,
                    () => _native.ClickUINavComponent(handles.UINavPcPtr, handles.TopUINavWidgetPtr, btnPtr),
                    $"原生点击「{ResolveActionLabel(ctx, actionId)}」", oneShot: true);
            }

            // 3. Soul choice modal (acquire / skip)
            if (actionId is "soul:acquire" or "soul:skip")
            {
                if (handles.UINavPcPtr == 0)
                {
                    return HandleStallOrEscalate(prevStatus, snap, now, "missing_uinav_handle", "未找到灵魂弹窗 UINavPC 句柄");
                }
                if (handles.ChoiceButtonCompPtrs is { Count: >= 2 } && handles.TopUINavWidgetPtr != 0)
                {
                    ulong btnPtr = handles.ChoiceButtonCompPtrs[actionId == "soul:acquire" ? 0 : 1];
                    return ExecuteNativeActionWithStallGuard(
                        prevStatus, snap, now, actionKey,
                        () => _native.ClickUINavComponent(handles.UINavPcPtr, handles.TopUINavWidgetPtr, btnPtr),
                        $"原生选择灵魂「{ResolveActionLabel(ctx, actionId)}」", oneShot: true);
                }
                // BP_InteractObjectReward binds Reject to Left and Accept to Right.
                bool acquire = actionId == "soul:acquire";
                ulong handBtn = acquire ? handles.HandChoiceRightCompPtr : handles.HandChoiceLeftCompPtr;
                if (handBtn != 0 && handles.TopUINavWidgetPtr != 0)
                {
                    string side = acquire ? "right" : "left";
                    var result = ExecuteNativeActionWithStallGuard(
                        prevStatus, snap, now, actionKey,
                        () => _native.ClickUINavComponent(handles.UINavPcPtr, handles.TopUINavWidgetPtr, handBtn),
                        $"原生选择灵魂「{ResolveActionLabel(ctx, actionId)}」 side={side}", oneShot: true);
                    if (result.ExecutedKeySummary == null || !handles.IsSoulHandChoice(snap.UiFocus)) return result;
                    _submittedSoul = (handles.CurrentInteractingObjectPtr, handles.InteractingSpotId);
                    _soulMovie = acquire && _config.EnableBattleSkip && _config.RouteH3 && _tableVisited &&
                        _table?.Choice is {Stage:"soul", Source:"H3", ActionId:"soul:acquire"} &&
                        snap.Exploration?.ActiveSoulChoice is { IsKeySoul:false, EffectiveCoinCost:>0 } bought &&
                        bought.SpotId==handles.InteractingSpotId && bought.EffectiveCoinCost<=snap.PlayerCoins
                        ? new(snap.GameLevel,snap.Round,handles.PlayerActorPtr,bought.SoulKey,
                            snap.PlayerCoins-bought.EffectiveCoinCost,now) : null;
                    return result with { SoulDispatch = (actionId, side) };
                }
                if (actionId == "soul:skip" && !handles.SearchPlayerPossessed)
                {
                    return ExecuteNativeActionWithStallGuard(
                        prevStatus, snap, now, actionKey,
                        () => _native.SimulateUINavReturn(handles.UINavPcPtr),
                        "原生跳过并关闭灵魂弹窗(SimulateReturn)");
                }
                return HandleStallOrEscalate(prevStatus, snap, now, "missing_soul_handle", "未找到灵魂弹窗确认按钮句柄");
            }

            // 3b. Hand-limit Discard Mode (WB_MainGame_BeforeStart_V2_C with bDiscardMode=true)
            // Direct native calls to BCS_HandCards_HandleDiscardCardSelected (0x144E6B000) & BCS_HandCards_ConfirmDiscard (0x144E693A0)
            // bypass the 5-tick InitDiscardTimer focus yank and WB_ChoiseHandItem_Right animation gate with 0ms reliability!
            if (actionId.StartsWith("discard:toggle_", StringComparison.OrdinalIgnoreCase) &&
                int.TryParse(actionId.Substring("discard:toggle_".Length), out int cardIdx))
            {
                if (handles.HandCardWidgets == null || cardIdx < 0 || cardIdx >= handles.HandCardWidgets.Count)
                {
                    return HandleStallOrEscalate(prevStatus, snap, now, "missing_discard_card", $"未找到弃牌候选卡#{cardIdx + 1}控件句柄");
                }
                HandCardWidgetHandle cardHandle = handles.HandCardWidgets[cardIdx];
                bool canDirectToggle = handles.HandCardsWidgetPtr != 0 && cardHandle.WidgetPtr != 0;
                if (!canDirectToggle && cardHandle.ClickTargetPtr == 0)
                {
                    return HandleStallOrEscalate(prevStatus, snap, now, "missing_discard_click_ptr", $"弃牌候选卡#{cardIdx + 1}控件指针为空");
                }
                ulong ownerWidget = handles.HandCardsWidgetPtr != 0 ? handles.HandCardsWidgetPtr : handles.TopUINavWidgetPtr;
                string verb = cardHandle.IsSelectedForDiscard ? "取消勾选" : "勾选弃置";
                return ExecuteNativeActionWithStallGuard(
                    prevStatus, snap, now, actionKey,
                    () => (canDirectToggle && _native.ToggleDiscardCard(handles.HandCardsWidgetPtr, cardHandle.WidgetPtr))
                          || (cardHandle.ClickTargetPtr != 0 && _native.ClickUINavComponent(handles.UINavPcPtr, ownerWidget, cardHandle.ClickTargetPtr)),
                    $"弃牌模式原生{verb} {ResolveActionLabel(ctx, actionId)}");
            }

            if (string.Equals(actionId, "discard:confirm", StringComparison.OrdinalIgnoreCase))
            {
                bool canDirectConfirm = handles.HandCardsWidgetPtr != 0;
                if (!canDirectConfirm && handles.DuelButtonCompPtr == 0)
                {
                    return HandleStallOrEscalate(prevStatus, snap, now, "missing_discard_confirm_btn", "未找到手牌容器或右下角确认弃牌按钮句柄");
                }
                if (!handles.DiscardCanConfirm)
                {
                    return HandleStallOrEscalate(prevStatus, snap, now, "discard_not_ready", $"已选弃牌数({handles.DiscardSelectedCount}/{handles.DiscardRequiredCount})未满足确认条件");
                }
                ulong ownerWidget = handles.HandCardsWidgetPtr != 0 ? handles.HandCardsWidgetPtr : handles.TopUINavWidgetPtr;
                return ExecuteNativeActionWithStallGuard(
                    prevStatus, snap, now, actionKey,
                    () => (canDirectConfirm && _native.ConfirmDiscard(handles.HandCardsWidgetPtr))
                          || (handles.DuelButtonCompPtr != 0 && _native.ClickUINavComponent(handles.UINavPcPtr, ownerWidget, handles.DuelButtonCompPtr)),
                    $"原生直调确认弃牌({handles.DiscardSelectedCount}/{handles.DiscardRequiredCount})");
            }

            // 3c. HandCards phase -> bottom-right 「对决」 button (WB_ChoiseHandItem_Right inside WB_MainGame_BeforeStart_V2_C)
            if (string.Equals(actionId, "turn:duel", StringComparison.OrdinalIgnoreCase))
            {
                if (handles.DuelButtonCompPtr == 0)
                {
                    return HandleStallOrEscalate(prevStatus, snap, now, "missing_duel_button", "未找到右下角「对决」原生按钮句柄");
                }
                ulong ownerWidget = handles.HandCardsWidgetPtr != 0 ? handles.HandCardsWidgetPtr : handles.TopUINavWidgetPtr;
                return ExecuteNativeActionWithStallGuard(
                    prevStatus, snap, now, actionKey,
                    () =>
                    {
                        if (_config.IsSolverAutopilotMode)
                        {
                            _duelHand = DuelHand(snap);
                            _duelCalls++;
                        }
                        if (!_native.ClickUINavComponent(handles.UINavPcPtr, ownerWidget, handles.DuelButtonCompPtr)) return false;
                        _pendingDuel = (snap.GameLevel, snap.Round, snap.Turn, now);
                        return true;
                    },
                    "原生点击右下角「对决」进入选杯环节");
            }

            // 4. Table cup direct selection (drink:cup_<slot>) — strictly forbidden during SelectTrickCard phase!
            if (actionId.StartsWith("drink:cup_", StringComparison.OrdinalIgnoreCase) &&
                int.TryParse(actionId.Substring("drink:cup_".Length), out int targetSlot))
            {
                if (handles.ActiveMainGameStatePhase == 1 ||
                    (handles.ActiveMainGameStateClass?.Contains("SelectTrickCard", StringComparison.OrdinalIgnoreCase) == true))
                {
                    return HandleStallOrEscalate(prevStatus, snap, now, "still_in_hand_cards_phase", "当前处于手牌环节(SelectTrickCard)，须先点击右下角「对决」再选杯");
                }
                if (snap.UiFocus?.ActorSelectionEnabled != true || handles.ActorSelectionSubsystemPtr == 0)
                {
                    return HandleStallOrEscalate(prevStatus, snap, now, "selection_disabled", "桌面选杯通道暂未开放(bSelectionEnabled=false)");
                }
                if (handles.RegisteredCupSlots != null && !handles.RegisteredCupSlots.Contains(targetSlot))
                {
                    return HandleStallOrEscalate(prevStatus, snap, now, "cup_not_registered", $"{FormatCupPos(targetSlot, snap.SlotLabels)}尚未注册进可点选列表");
                }
                if (handles.CupSlotActorPtrs == null || !handles.CupSlotActorPtrs.TryGetValue(targetSlot, out ulong glassPtr) || glassPtr == 0)
                {
                    return HandleStallOrEscalate(prevStatus, snap, now, "missing_glass_actor", $"未找到{FormatCupPos(targetSlot, snap.SlotLabels)}原生 Actor 指针");
                }
                return ExecuteNativeActionWithStallGuard(
                    prevStatus, snap, now, actionKey,
                    () =>
                    {
                        bool picked = _native.SelectAndConfirmActor(handles.ActorSelectionSubsystemPtr, glassPtr);
                        if (picked && _config.TableH3 && _config.IsSolverAutopilotMode && _tableVisited &&
                            IsPlayerGlassPhase(handles) && !snap.IsReverseGlassSelect &&
                            snap.ForcedDrinksRemaining<2 && _table?.Choice is { Stage:"glass" })
                            _drinkReceipt=(snap.GameLevel,snap.Round,snap.Turn,snap.CupOrderEpoch,targetSlot,glassPtr,now);
                        if (!picked && _tableVisited && _table?.Choice is { Stage:"glass" } choice)
                            _native.Log(1,$"[L6] drink blocked request={choice.RequestId} r={snap.Round} t={snap.Turn} slot={targetSlot} attempt={_l1RetryCount+1}");
                        return picked;
                    },
                    $"原生直选饮用{FormatCupPos(targetSlot, snap.SlotLabels)}");
            }

            // 5. Table trick card direct activation (trick:<ruleId>#<instanceId>[@cup_<targetSlot>])
            // Prefers WB_MainGame_SkillCard_C inside WB_MainGame_BeforeStart_V2_C (SelectTrickCard phase),
            // falling back to legacy 3D ABCS_SkillItem RegisteredActors when HandCardWidgets is unavailable.
            if (actionId.StartsWith("trick:", StringComparison.OrdinalIgnoreCase))
            {
                ParseTrickAction(actionId, out string ruleId, out int? skillItemId, out int? targetCupSlot);
                if (ruleId == "heaven_or_hell") SyncTimeDilation(1.0f, now);
                CoinIntent? coin = _tableVisited && _table?.Front is bool front && ruleId == "heaven_or_hell"
                    ? new CoinIntent(front, 0.5) : snap.SolverTopK?.FirstOrDefault(a => a.ActionId == actionId)?.Coin;
                _pendingCoin = null;
                int preCount = snap.PlayerTricks.Count(t => !t.IsPassive && string.Equals(t.RuleId, ruleId, StringComparison.OrdinalIgnoreCase));

                ulong cardWidgetClickPtr = ResolveHandCardWidgetClickPtr(handles.HandCardWidgets, ruleId, skillItemId);
                if (cardWidgetClickPtr != 0)
                {
                    ulong ownerWidget = handles.HandCardsWidgetPtr != 0 ? handles.HandCardsWidgetPtr : handles.TopUINavWidgetPtr;
                    SupervisorTickOutput widgetRes = ExecuteNativeActionWithStallGuard(
                        prevStatus, snap, now, actionKey,
                        () => _native.ClickUINavComponent(handles.UINavPcPtr, ownerWidget, cardWidgetClickPtr),
                        $"原生点击手牌发动酒诡「{ResolveActionLabel(ctx, actionId)}」");
                    if (!string.IsNullOrEmpty(widgetRes.ExecutedKeySummary) && targetCupSlot.HasValue)
                    {
                        _pendingTrickTarget = new PendingTrickTarget(targetCupSlot.Value, ruleId, preCount,
                            snap.Round, snap.Turn, now, coin, BindTargetOrigin(snap,handles,ruleId,targetCupSlot.Value));
                    }
                    return widgetRes;
                }

                if (snap.UiFocus?.ActorSelectionEnabled != true || handles.ActorSelectionSubsystemPtr == 0)
                {
                    return HandleStallOrEscalate(prevStatus, snap, now, "selection_disabled", "手牌控件与桌面选卡通道暂未就绪");
                }
                ulong cardActorPtr = ResolveSkillCardActorPtr(handles.SkillCardActors, ruleId, skillItemId);
                if (cardActorPtr == 0)
                {
                    return HandleStallOrEscalate(prevStatus, snap, now, "missing_skill_actor", $"未在手牌控件或 RegisteredActors 中匹配到酒诡「{ruleId}」");
                }
                SupervisorTickOutput res = ExecuteNativeActionWithStallGuard(
                    prevStatus, snap, now, actionKey,
                    () => _native.SelectAndConfirmActor(handles.ActorSelectionSubsystemPtr, cardActorPtr),
                    $"原生精准发动酒诡「{ResolveActionLabel(ctx, actionId)}」");
                if (!string.IsNullOrEmpty(res.ExecutedKeySummary) && targetCupSlot.HasValue)
                {
                    _pendingTrickTarget = new PendingTrickTarget(targetCupSlot.Value, ruleId, preCount, snap.Round, snap.Turn, now, coin);
                }
                return res;
            }

            // 6. 3D Bar Exploration zero-walking direct interaction (search:spot_<id>)
            if (actionId.StartsWith("search:spot_", StringComparison.OrdinalIgnoreCase) &&
                int.TryParse(actionId.Substring("search:spot_".Length), out int spotId) &&
                spotId > 0 && spotId <= 255)
            {
                if (handles.SearchModeSubsystemPtr == 0 || handles.IsSearchEventScene || handles.CurrentInteractingObjectPtr != 0)
                {
                    return HandleStallOrEscalate(prevStatus, snap, now, "search_busy", "3D 探索子系统忙或事件播放中，暂缓交互");
                }
                if (_config.IsSolverAutopilotMode && handles.SearchPlayerPossessed && snap.Exploration is { } bar)
                {
                    _status = AutopilotStatusId.Running;
                    if ((now - _lastActionUtc).TotalMilliseconds < MinNativeActionIntervalMs ||
                        handles.ActiveSearchSpotIds?.Contains(spotId) != true ||
                        (_pendingSpot != 0 && _pendingSpot != spotId))
                    {
                        _detailZh = $"等待探索目标核实 (上次={_pendingSpot} 候选={spotId})";
                        return BuildTickOutput(prevStatus, false);
                    }
                    _pendingSpot = spotId;
                    _spotAttempts++;
                    _spotSentUtc = _lastActionUtc = now;
                    _beforeCoins = snap.PlayerCoins;
                    _beforeSearchCount = bar.RemainingSearchCount;
                    _beforeRabbitCount = HasRabbitAt(bar, spotId) ? bar.ActiveUnfoundRabbitCount : 0;
                    _rabbitAbsent = 0;
                    bool sent = _native.InteractSearchSpot(handles.SearchModeSubsystemPtr, (byte)spotId);
                    _spotSent |= sent;
                    _detailZh = $"探索请求 Spot {spotId} {GameCatalog.FormatInteractSpotNameZh(spotId)} attempt={_spotAttempts} sent={sent}";
                    return BuildTickOutput(prevStatus, false, sent ? _detailZh : null);
                }
                string spotName = GameCatalog.FormatInteractSpotNameZh(spotId);
                return ExecuteNativeActionWithStallGuard(
                    prevStatus, snap, now, actionKey,
                    () => _native.InteractSearchSpot(handles.SearchModeSubsystemPtr, (byte)spotId),
                    $"原生零走路直达交互「{spotName}(Spot {spotId})」");
            }

            return HandleStallOrEscalate(prevStatus, snap, now, "unsupported_native_action", $"未知的进程内动作 '{actionId}'");
        }

        private SupervisorTickOutput StopUnverified(AutopilotStatusId previous, DateTime now, string reason)
        {
            _native.Log(1, $"[L6] progress stalled: {reason}");
            DisarmCoinFlipIfArmed();
            SyncTimeDilation(1.0f, now);
            DegradeToAdvisor(reason);
            return BuildTickOutput(previous, true);
        }

        // A paid reroll may draw exactly the same combination. Wait for the
        // charge AND the counter. A disappearing price/left binding alone is
        // never a new decision: accepting here can cancel the outstanding change.
        private SupervisorTickOutput? WaitForRuleChange(AutopilotStatusId previous, LiveSnapshot snap,
            NativeActionHandles h, PendingRuleChange pending, DateTime now)
        {
            var before = pending.Offer;
            var offer = snap.RuleSuggestion;
            var elapsed = (now - pending.SentUtc).TotalMilliseconds;
            bool visible = snap.UiFocus is { ChoiceCount: 0, ActiveWidgetClass: "WB_Choise_C",
                ActiveSubWidgetClass: null or "WB_Choise_C", WaitingInputCooldown: false } &&
                h.TopUINavWidgetPtr != 0 && h.UINavPcPtr != 0 && h.HandChoiceRightCompPtr != 0;
            if (visible && offer != null)
            {
                if (offer.ChangesUsedThisTurn == before.ChangesUsedThisTurn + 1 &&
                    snap.PlayerCoins == pending.Coins - before.ChangeCoinCost &&
                    (offer.ChangeCoinCost >= 0 || elapsed >= OneShotStallTimeoutMs))
                {
                    _native.Log(0, $"[L6] rule change verified coins={pending.Coins}->{snap.PlayerCoins} used={offer.ChangesUsedThisTurn}");
                    _pendingRuleChange = null;
                    return null;
                }
                if (elapsed >= OneShotStallTimeoutMs && pending.Attempts < 2 &&
                    snap.PlayerCoins == pending.Coins && h.HandChoiceLeftCompPtr != 0 &&
                    AutopilotGuardrails.CanRerollRule(snap) &&
                    AutopilotGuardrails.RuleOfferKey(offer) == AutopilotGuardrails.RuleOfferKey(before))
                {
                    // Only the unchanged, fully priced original offer may be
                    // reconsidered. The host has to authorize a fresh decision.
                    if (!pending.Retrying)
                    {
                        pending.Retrying = true;
                        _native.Log(1, "[L6] rule change not applied, re-evaluate original offer");
                        ResetStallTracker();
                        _table = null;
                    }
                    if (elapsed < 2 * OneShotStallTimeoutMs) return null;
                }
            }
            if (elapsed >= 2 * OneShotStallTimeoutMs)
                return StopUnverified(previous, now, $"换诡未确认，币 {pending.Coins}→{snap.PlayerCoins}，已换 {before.ChangesUsedThisTurn}→{offer?.ChangesUsedThisTurn}，不再点击");
            _status = AutopilotStatusId.Running;
            _detailZh = "等待换诡扣款与新提议";
            return BuildTickOutput(previous, false);
        }

        private static (int, int, int, int, int, int, int) DuelHand(LiveSnapshot s) =>
            (s.GameLevel, s.Round, s.Turn, s.PlayerDrunk, s.FemmeDrunk, s.PlayerCoins, s.PlayerTricks.Count);

        private void ResetDuelCalls()
        {
            _duelCalls = 0;
            _duelRecoveryTried = false;
            _duelRetryAfter = DateTime.MinValue;
            // A glass request can be superseded before a glass dispatch. Do
            // not carry the previous hand's L1 retry count back into the UI.
            if (_activeActionKey.EndsWith("|turn:duel", StringComparison.Ordinal))
                _activeActionKey = string.Empty;
        }

        private SupervisorTickOutput? CheckDuelProgress(AutopilotStatusId previous, LiveSnapshot s,
            NativeActionHandles h, DateTime now, bool safe)
        {
            if (_duelCalls == 0) return null;
            if (_duelHand != DuelHand(s))
            {
                ResetDuelCalls();
                return null;
            }
            if (now < _duelRetryAfter)
            {
                _status = AutopilotStatusId.Running;
                _detailZh = "等待手牌或对白更新";
                return BuildTickOutput(previous, false);
            }
            if (_duelCalls >= 6)
                return StopUnverified(previous, now, $"turn:duel 连续 {_duelCalls} 次未进入选杯，停止重复点击");
            if (_duelCalls < 3 || _duelRecoveryTried) return null;
            // Both ordinary play and a real stall can have a persistent visible
            // subtitle, even one marked WaitingForNext. Never advance it merely
            // because it was observed. Limit recovery to one attempt per hand.
            _duelRecoveryTried = true;
            _duelRetryAfter = now.AddMilliseconds(L1StallTimeoutMs);
            ResetStallTracker();
            _status = AutopilotStatusId.Running;
            _detailZh = $"turn:duel 连续 {_duelCalls} 次未进入选杯，重新核对牌桌";
            bool sent = false;
            if (safe && s is { InMatch: true, Phase: "trick_and_drink", CurrentActor: "player",
                    IsDiscardMode: false, PlayerBusted: false, FemmeBusted: false, Exploration: null } &&
                s.UiFocus is { ActorSelectionEnabled: false, ActiveWidgetClass: "WB_MainGame_BeforeStart_V2_C",
                    ActiveSubWidgetClass: null or "WB_MainGame_BeforeStart_V2_C", HandChoiceSide: null,
                    DialogueVisible: true, DialogueRequestId: > 0 } ui &&
                !string.IsNullOrWhiteSpace(ui.DialogueText) &&
                s.Story is not { InStory: true } and not { Challenge: true } and not { DirectorEvent: true } &&
                s.EndingPlan?.IsActive != true && _pendingTrickTarget == null && !IsPlayerGlassPhase(h) &&
                h is { HandCardsDiscardMode: false, HandCardsWidgetPtr: > 0, DuelButtonCompPtr: > 0,
                    DialogueSubsystemPtr: > 0, UINavPcPtr: > 0, HandChoiceLeftCompPtr: 0, HandChoiceRightCompPtr: 0,
                    IsSearchEventScene: false, ActiveSkillSelectGlassClass: null } &&
                h.TopUINavWidgetPtr == h.HandCardsWidgetPtr && h.ChoiceButtonCompPtrs is not { Count: > 0 } &&
                AutopilotGuardrails.CheckIrreversibleRedlines(s, _config, proposedActionId: "turn:duel").Allowed)
            {
                _lastActionUtc = now;
                int req = ui.DialogueRequestId;
                if (ui.DialogueWaitingForNext)
                {
                    int rc = _native.DialogueNext(h.DialogueSubsystemPtr, req, h.UINavPcPtr);
                    sent = rc > 0;
                    _detailZh += $"，Chobi Input.Next req={req} rc={rc}";
                }
                else
                {
                    sent = _native.CompleteDialogueReveal(h.DialogueSubsystemPtr, req);
                    _detailZh += $"，快展当前台词 req={req} sent={sent}";
                }
            }
            _native.Log(1, $"[L6] {_detailZh}");
            // Return before table arbitration. TickWithDirtyFlags invalidates
            // the old H3 reply, so the next action requires a fresh snapshot.
            return BuildTickOutput(previous, false, sent ? _detailZh : null);
        }

        private static bool HasRabbitAt(BarExplorationSnapshot bar, int spotId) =>
            bar.RadarEnabled && bar.RadarTargets?.Any(t => t.SpotId == spotId &&
                string.Equals(t.TargetKind, "rabbit", StringComparison.OrdinalIgnoreCase)) == true;

        private void ClearSpot()
        {
            _pendingSpot = _spotAttempts = 0;
            _beforeRabbitCount = _rabbitAbsent = 0;
            _sawInteraction = _spotSent = false;
            _idleBar = default;
        }

        // A successful call is only a dispatch. Observe subsequent, independently read frames.
        private void ObserveSettlement(LiveSnapshot snap, NativeActionHandles h, DateTime now)
        {
            var ui = snap.UiFocus;
            if (!snap.InMatch || snap.Phase != "femme_rule_reveal") _acceptedRule = default;
            if (snap.GameLevel != 4 || (snap.Story?.IsFinal != true && snap.Phase is "trick_and_drink" or "bottle_rack_setup"))
            {
                _finalChoice = null;
                _finalInstance = 0;
                _finalRound = 0;
                _finalSource = null;
            }
            if (_storyPick.Name != null && snap.Story is { } scene &&
                (scene.Registered.All(a => a.Ptr != _storyPick.Actor || a.Picked == true)))
            {
                _native.Log(0, $"[L4e] {_storyPick.Name} picked={scene.Registered.Any(a => a.Ptr == _storyPick.Actor && a.Picked == true)} owned={scene.Keys.Contains(_storyPick.Name)} registered={scene.Registered.Any(a => a.Ptr == _storyPick.Actor)}");
                _storyPick = default;
            }
            if (ui == null || h.UINavPcPtr == 0) _infoAbsent = 0;
            else if (_lastInfo.Widget != 0)
            {
                // Require two readable nav samples. A different subwidget above
                // the same parent is not a close, nor is an unresolved class.
                bool empty = h.TopUINavWidgetPtr == 0 && ui.ActiveWidgetClass == null && ui.ActiveSubWidgetClass == null;
                bool replaced = h.TopUINavWidgetPtr != 0 && ui.ActiveWidgetClass != null &&
                    (ui.ActiveSubWidgetClass == null || ui.ActiveSubWidgetClass == ui.ActiveWidgetClass) &&
                    (ui.ActiveWidgetClass, h.TopUINavWidgetPtr) != _lastInfo;
                bool gone = empty || replaced;
                _infoAbsent = gone ? _infoAbsent + 1 : 0;
                if (_infoAbsent >= 2)
                {
                    _native.Log(0, $"[L4c] {_lastInfo.Class} closed verified attempts={_infoAttempts} phase={snap.Phase}");
                    if (_lastInfo.Class == "WB_LevelUpOk_C" && !_retriedAfterLevelUp && !_spotSent &&
                        _pendingSpot != 0 && snap.Exploration is { IsWinSearch: false })
                    {
                        _retriedAfterLevelUp = true;
                        _native.Log(0, $"[L6] level-up closed, re-evaluate rejected spot={_pendingSpot}");
                        ClearSpot();
                    }
                    _lastInfo = default;
                }
                else if (!gone && h.TopUINavWidgetPtr == _lastInfo.Widget)
                {
                    _infoAccepted |= h.InfoConfirmed;
                    if (!_infoTimeoutLogged && (_infoAttempts >= 3 || _infoAccepted) &&
                        (now - _infoAttemptUtc).TotalSeconds >= 3)
                    {
                        _infoTimeoutLogged = true;
                        _native.Log(1, $"[L4c] {_lastInfo.Class} still open attempts={_infoAttempts} confirmed={_infoAccepted}");
                    }
                }
            }

            if (!_config.IsSolverAutopilotMode) return;
            if (snap.InMatch || h.CurrentInteractingObjectPtr != _submittedSoul.Object ||
                h.InteractingSpotId != _submittedSoul.Spot)
            {
                _submittedSoul = default;
                _soulMovie = null;
            }
            if (snap.InMatch && snap.Phase is "trick_and_drink" or "bottle_rack_setup" &&
                (h.ActiveMainGameStateClass != null || h.HandChoiceRightCompPtr != 0 || snap.Round != _barRun.Round))
            {
                if (_waitingForStart || _pendingSpot is 13 or 15)
                    _native.Log(0, $"[L4b] table resumed round={snap.Round} phase={snap.Phase}");
                _barRun = default;
                _waitingForStart = _retriedAfterLevelUp = false;
                _visitedSpots.Clear();
                _unavailableSpots.Clear();
                ClearSpot();
                return;
            }
            if (!h.SearchPlayerPossessed || snap.Exploration is not { } bar) return;
            var run = (h.PlayerActorPtr, snap.GameLevel, snap.Round);
            if (_barRun != run)
            {
                _barRun = run;
                _waitingForStart = _retriedAfterLevelUp = false;
                _visitedSpots.Clear();
                _unavailableSpots.Clear();
                ClearSpot();
            }
            if (_pendingSpot == 0 || ui == null) return;
            if (_pendingSpot == 15 && snap.Story?.Has("CS_Search_DoorToBar") == true)
            {
                _native.Log(0, "[L6] DoorToBar script verified");
                _waitingForStart = true;
                ClearSpot();
                return;
            }
            if (_pendingSpot == 13 && (ui.ActiveSubWidgetClass ?? ui.ActiveWidgetClass) == "WB_ChoiseSimple_C" &&
                ui.ChoiceCount > 0 && ui.ChoiceTexts?.Any(t => t.Contains("和梵一决胜负", StringComparison.Ordinal)) == true)
            {
                _native.Log(0, $"[L4b] Fam duel choice verified req={ui.DialogueRequestId}");
                _waitingForStart = true;
                ClearSpot();
                return;
            }
            if (!_sawInteraction && (h.InteractingSpotId == _pendingSpot || bar.ActiveSoulChoice?.SpotId == _pendingSpot))
            {
                _sawInteraction = true;
                _native.Log(0, $"[L4b] interaction opened spot={_pendingSpot}");
            }
            if (_pendingSpot is 13 or 15 || h.CurrentInteractingObjectPtr != 0 || bar.ActiveSoulChoice != null ||
                h.IsSearchEventScene || h.TopUINavWidgetPtr != 0) return;
            // At the coin cap a free rabbit can finish between samples with no
            // money or search-count delta. Require the same target gone twice.
            bool rabbitTaken = _spotSent && _beforeRabbitCount > 0 && bar.RadarEnabled &&
                bar.ActiveUnfoundRabbitCount == _beforeRabbitCount - 1 &&
                (bar.ActiveUnfoundRabbitCount == 0 || bar.RadarTargets != null) && !HasRabbitAt(bar, _pendingSpot);
            _rabbitAbsent = rabbitTaken ? _rabbitAbsent + 1 : 0;
            if (_sawInteraction || snap.PlayerCoins != _beforeCoins || bar.RemainingSearchCount != _beforeSearchCount ||
                _rabbitAbsent >= 2)
            {
                _native.Log(0, $"[L4b] interaction ended spot={_pendingSpot} coins={_beforeCoins}->{snap.PlayerCoins} remaining={_beforeSearchCount}->{bar.RemainingSearchCount} rabbitConfirmed={_rabbitAbsent >= 2}");
                _visitedSpots.Add(_pendingSpot);
                ClearSpot();
            }
        }

        private string? FinalGlass(LiveSnapshot snap) => snap.EndingPlan is { IsActive: true } plan
            ? plan.FinalBattleStepsZh?.LastOrDefault() is "封闭地狱" or "继续干杯" ? plan.FinalBattleStepsZh.Last() : null
            : _config.TargetEnding == "none" ? "继续干杯" : null;

        // 10:08:40, seq 1306 -> 1338 -> 1345. E110 sets ReturnedThisWin
        // only after each pickup. The third win is still recorded as two.
        // The session already proved the exact winning Battle_Win instance.
        private static bool AwaitingReward(LiveSnapshot s, NativeActionHandles h, StoryFrame scene, StoryActor candidate)
        {
            if (s is not {InMatch:true, Phase:"round_settling", FemmeBusted:true, PlayerBusted:false,
                    Exploration:null, UiFocus.ActorSelectionEnabled:true} ||
                h is not {ActiveMainGameStateClass:"GA_MainGameState_BustBartender_C",
                    IsSearchEventScene:false, CurrentInteractingObjectPtr:0} ||
                scene is not {Nested:NestedStory.Reward, DirectorEvent:false, Challenge:false, RunEndings:[],
                    Scripts:[{Asset:"CS_Battle_Win", Command:"BCS_ChobiCommand_WaitPickKeyItems", Ptr:>0,Instance:>0}]} ||
                candidate is not {Ptr:>0, PickReady:true, Picked:false, Key:{} key} || scene.Keys.Contains(key)) return false;

            // A fragment can only be collected in the match in which Kiss
            // was actually used. Holding a card or having the tip is insufficient.
            if (key=="KEY_GODDESS_FRAGMENT")
                // The ordinary #275 branch can also run before chapter three
                // on a later journey with Lust unlocked. E110 stays at 3.
                return s.GameLevel is >=1 and <=3 && scene.Registered.Length==1 && scene.Spit.Length==0 &&
                    (s.Progress?.Kiss==true || s.SolverTable?.PukeyKissUsedThisRound==true);
            if (s.GameLevel!=3 || scene.Wins!=2 || key is not ("KEY_GOLD" or "KEY_SILVER")) return false;
            string other=key=="KEY_GOLD" ? "KEY_SILVER" : "KEY_GOLD";
            if (scene.Returned.Length==0)
                return !scene.Keys.Contains(other) && scene.Registered.Length==2 &&
                    scene.Registered.Any(a=>a.Ptr!=0 && a.Ptr!=candidate.Ptr && a.Key==other && a.Picked==false && a.PickReady);
            // The companion must be both returned and owned, with just one
            // remaining candidate. The next actor is never inferred by index.
            return scene.Returned is [var previous] && previous==other && scene.Keys.Contains(other) &&
                scene.Registered.Length==1;
        }

        private SupervisorTickOutput SelectStoryActor(AutopilotStatusId prev, LiveSnapshot snap,
            NativeActionHandles h, StoryFrame scene, DateTime now, bool safe)
        {
            _status = AutopilotStatusId.Running;
            _detailZh = "等待剧情选择就绪";
            if (!safe || h.ActorSelectionSubsystemPtr == 0 || h.UINavPcPtr == 0 || h.TopUINavWidgetPtr != 0 ||
                h.HandChoiceLeftCompPtr != 0 || h.HandChoiceRightCompPtr != 0 || h.ChoiceButtonCompPtrs is { Count: > 0 } ||
                snap.UiFocus is not { ActiveWidgetClass: null, ActiveSubWidgetClass: null, HandChoiceSide: null,
                    DialogueWaitingForNext: false } || IsInteractiveMainGameState(h) || snap.IsDiscardMode ||
                h.ActiveSkillSelectGlassClass != null || h.SearchPlayerPossessed)
                return BuildTickOutput(prev, false);

            StoryActor? target = null;
            if (snap.GameLevel == 4 && scene.Scripts is [{Ptr:>0, Instance:>0,
                    Command:"BCS_ChobiCommand_WaitSelectGlass"} select] &&
                (select.Asset == "CS_EVENT_230_00" || (select.Asset == "CS_Battle_Win" && scene.Nested == NestedStory.Final)) &&
                scene.RunEndings.Length==0 && FinalGlass(snap) is { } wish)
            {
                // Only the two publicly labelled candidates of the current script.
                var cups = scene.Registered.Where(a => a.Label != null).ToArray();
                if (cups.Length == 2 && cups.All(a => a.Ptr != 0 && scene.Registered.Count(b => b.Ptr == a.Ptr) == 1) &&
                    cups.Count(a => a.Label == "封闭地狱") == 1 &&
                    cups.Count(a => a.Label == "继续干杯") == 1) target = cups.Single(a => a.Label == wish);
            }
            else if (snap.GameLevel is >= 1 and <= 3 && !scene.IsFinal)
            {
                // Keep the pending key first even when TMap order changes.
                foreach (var a in scene.Registered.OrderByDescending(a => a.Ptr == _storyPick.Actor)
                    .ThenByDescending(a => a.Class == snap.UiFocus?.SelectedActorClass))
                {
                    if (a.Key is not string key || a.Picked == true) continue;
                    if (key != "KEY_GODDESS_FRAGMENT" && snap.GameLevel != 3) continue;
                    string asset = key == "KEY_GODDESS_FRAGMENT" ? "CS_EVENT_GoddessFragment_00" : "CS_EVENT_110_00";
                    bool wait = scene.Scripts.Any(c => c.Asset == asset && c.Command == "BCS_ChobiCommand_WaitPickKeyItems");
                    if (scene.Has("CS_Battle_Win"))
                    {
                        // The same Battle_Win instance can run E110 and then
                        // GoddessFragment. Only its current weak candidates
                        // with independent reward evidence may be selected.
                        if (scene.Nested != NestedStory.Reward || !a.PickReady || a.Picked != false ||
                            scene.Registered.Count(b => b.Key == key || b.Ptr == a.Ptr) != 1 ||
                            (!(key == "KEY_GODDESS_FRAGMENT" ? scene.Spit : scene.Returned).Contains(key) &&
                                !AwaitingReward(snap,h,scene,a))) continue;
                        wait = true;
                    }
                    if (scene.Scripts.Any(c => c.Command == "BCS_ChobiCommand_WaitPickKeyItems") && !a.PickReady) continue;
                    // With no resolved script, require the unique event actor AND
                    // a winning Bust AND the corresponding current-win reward.
                    if (!wait && (scene.InStory || snap.Phase != "round_settling" || !snap.FemmeBusted || snap.PlayerBusted ||
                        h.ActiveMainGameStateClass != "GA_MainGameState_BustBartender_C" ||
                        !(key == "KEY_GODDESS_FRAGMENT" ? scene.Spit : scene.Returned).Contains(key))) continue;
                    target = a;
                    break;
                }
            }
            if (target == null || target.Ptr == 0) return BuildTickOutput(prev, false);

            string name = target.Key ?? target.Label!;
            if (!AutopilotGuardrails.CheckIrreversibleRedlines(snap, _config, proposedActionId: "story:" + name).Allowed)
                return BuildTickOutput(prev, false);
            var id = (snap.GameLevel, snap.Round, target.Ptr, name);
            if (_storyPick != id) { _storyPick = id; _storyAttempts = 0; }
            _detailZh = $"等待剧情物件回读 {name} attempt={_storyAttempts}";
            if ((_storyAttempts > 0 && (now - _storyPickTime).TotalSeconds < 2) || _storyAttempts >= 3 ||
                (now - _lastActionUtc).TotalMilliseconds < MinNativeActionIntervalMs)
                return BuildTickOutput(prev, false);
            _storyPickTime = _lastActionUtc = now;
            _storyAttempts++;
            bool sent = _native.SelectAndConfirmActor(h.ActorSelectionSubsystemPtr, target.Ptr);
            if (sent && target.Label != null)
            {
                _finalChoice = name;
                _finalInstance = scene.Scripts[0].Instance;
                _finalSource = scene.Scripts[0].Asset;
                _finalRound = snap.Round;
            }
            _detailZh = $"原生选择剧情物件 {name} attempt={_storyAttempts} sent={sent}";
            if (!sent) _native.Log(1, _detailZh);
            return BuildTickOutput(prev, false, sent ? _detailZh : null);
        }

        private static bool EmptyBarSelector(LiveSnapshot s,NativeActionHandles h) =>
            h is { EmptyResumeSelector:true, SearchPlayerPossessed:true, ActorSelectionSubsystemPtr:>0 } &&
            s is {InMatch:false,Phase:"bar_exploration",Exploration.IsChallengeMode:false,
                UiFocus:{SelectedActorName:null,SelectedActorClass:null,SelectedCupSlot:null},
                Story:{Challenge:false,Registered:[]}};

        // Continue can leave an enabled, empty selector behind all three
        // shop stages. A shop question grants no authority to click a hand,
        // accept an unrelated dialog, or advance a sale we did not submit.
        private bool ResumedShopScript(LiveSnapshot s, NativeActionHandles h)
        {
            if (!_config.TableH3 || !_config.RouteH3 || s.EndingPlan?.IsActive == true ||
                !_sawInteraction || _pendingSpot <= 0 || _pendingSpot != h.InteractingSpotId ||
                !EmptyBarSelector(s,h) ||
                h is not {CurrentInteractingObjectPtr:>0, IsSearchEventScene:false,
                    HandCardsWidgetPtr:0, HandCardsDiscardMode:false, DuelButtonCompPtr:0} ||
                s is not {CurrentActor:"player", UiFocus:{ } ui,
                    Exploration:{IsWinSearch:true, ActiveSoulChoice:{IsKeySoul:false} offer},
                    Story:{DirectorEvent:false, Scripts:[{Instance:>0, Ptr:>0} cmd]}} ||
                offer.SpotId != h.InteractingSpotId) return false;
            bool sent = _submittedSoul == (h.CurrentInteractingObjectPtr, h.InteractingSpotId);
            if (ui.DialogueWaitingForNext)
                return ui is {DialogueVisible:true, ActiveWidgetClass:null, ActiveSubWidgetClass:null} &&
                    h.TopUINavWidgetPtr == 0 && (cmd.Asset, cmd.Command, sent) is
                    ("CS_Search_InteractSoul","BCS_ChobiCommand_ChoiceDialogue",false) or
                    ("CS_Search_AcquireSoul","BCS_ChobiCommand_AcceptDialogue",true);
            return sent && cmd is {Asset:"CS_Search_AcquireSoul", Command:"BCS_ChobiCommand_ShowSoulResult"} &&
                ui.ActiveWidgetClass is "WB_SoulResult_C" or "WB_SoulTrickResult_C";
        }

        private bool CanRunScript(LiveSnapshot snap, NativeActionHandles h, bool safe) =>
            safe && snap.UiFocus is { HandChoiceSide: null, ChoiceCount: 0 } focus &&
            (!focus.ActorSelectionEnabled || FirstVisitTutorial(snap,h) || ResumedShopScript(snap,h) ||
                (EmptyBarSelector(snap,h) && focus.DialogueWaitingForNext &&
                 snap.Story is { Scripts:[{Command:"BCS_ChobiCommand_Dialogue" or "BCS_ChobiCommand_WaitNext"}] }) ||
                (focus.ActiveWidgetClass == "WB_ItemGet_C" && h.InfoOkButtonPtr != 0 &&
                snap.Story?.Scripts.Any(c => c.Command == "BCS_ChobiCommand_WaitPickKeyItems") == true)) &&
            h.HandChoiceLeftCompPtr == 0 && h.HandChoiceRightCompPtr == 0 && h.ChoiceButtonCompPtrs is not { Count: > 0 } &&
            !IsInteractiveMainGameState(h) && h.UINavPcPtr != 0 && !snap.IsDiscardMode && h.ActiveSkillSelectGlassClass == null;

        private SupervisorTickOutput ConfirmDialog(AutopilotStatusId previous, LiveSnapshot snap,
            NativeActionHandles h, DateTime now, bool safe)
        {
            _status = AutopilotStatusId.Running;
            var ui = snap.UiFocus!;
            string? name = ui.ActiveWidgetClass;
            if (_room is {Step:RoomStep.Entered} visit && (now-visit.Since).TotalSeconds >= 150)
                return StopUnverified(previous, now, "里屋 Entered 弹窗超时，未确认进屋");
            if (!CanRunScript(snap, h, safe) || name == null || InfoDialog.For(name) is not { } dialog ||
                (ui.ActiveSubWidgetClass != null && ui.ActiveSubWidgetClass != name) ||
                h.TopUINavWidgetPtr == 0 || h.InfoOkButtonPtr == 0)
            {
                _detailZh = $"等待 {name ?? ui.ActiveSubWidgetClass} 独占导航并绑定 OkButton";
                return BuildTickOutput(previous, false);
            }
            var key = (name, h.TopUINavWidgetPtr);
            if (_lastInfo.Widget != 0 && _lastInfo != key)
            {
                _detailZh = $"核实 {_lastInfo.Class} 已关闭";
                return BuildTickOutput(previous, false);
            }
            if (h.InfoBlocked || h.InfoConfirmed || (_lastInfo == key && _infoAccepted) || !h.InfoReady)
            {
                _detailZh = h.InfoBlocked ? $"{name} 当前模式不可确认" :
                    h.InfoConfirmed || (_lastInfo == key && _infoAccepted) ? $"{name} 已接受，等待关闭" : $"等待 {name} 淡入";
                return BuildTickOutput(previous, false);
            }
            // ItemGet also checks real time and SoulResult may still be playing In.
            // Reserve their final attempt until at least 10 s after the first dispatch.
            int retrySeconds = _infoAttempts == 2 && name is "WB_ItemGet_C" or "WB_SoulResult_C" ? 8 : 2;
            if (_lastInfo == key && (_infoAttempts >= 3 || (now - _infoAttemptUtc).TotalSeconds < retrySeconds))
            {
                _detailZh = $"等待 {name} 关闭 (尝试 {_infoAttempts}/3)";
                return BuildTickOutput(previous, false);
            }
            if ((now - _lastActionUtc).TotalMilliseconds < MinNativeActionIntervalMs)
                return BuildTickOutput(previous, false);
            if (_lastInfo != key)
            {
                _lastInfo = key;
                _infoAttempts = _infoAbsent = 0;
                _infoTimeoutLogged = _infoAccepted = false;
            }
            ++_infoAttempts;
            _lastActionUtc = _infoAttemptUtc = now;
            bool ok = _native.ClickUINavComponent(h.UINavPcPtr, h.TopUINavWidgetPtr, h.InfoOkButtonPtr);
            _detailZh = $"发送确认 {name} {dialog.Confirm} attempt={_infoAttempts} sent={ok}，待核实关闭";
            return BuildTickOutput(previous, false, ok ? _detailZh : null);
        }

        private SupervisorTickOutput AdvanceScript(AutopilotStatusId previous, LiveSnapshot snap,
            NativeActionHandles h, DateTime now, bool safe)
        {
            _status = AutopilotStatusId.Running;
            var ui = snap.UiFocus!;
            if (!CanRunScript(snap, h, safe) || (snap.Exploration?.ActiveSoulChoice != null && !h.SearchPlayerPossessed))
            {
                _detailZh = $"暂缓对白 (nav={h.UINavPcPtr != 0} safe={safe} actor={ui.ActorSelectionEnabled} hand={h.HandCardsWidgetPtr != 0})";
                return BuildTickOutput(previous, false);
            }
            bool explicitNext = snap.Story?.ExplicitNext == true || RoomWaitNext(snap.Story);
            bool nestedWait = snap.Story?.Scripts.Any(c => c.Asset is "CS_Battle_Win" or "CS_Search_DoorToBar" &&
                c.Command == "BCS_ChobiCommand_WaitNext") == true;
            if (((!ui.DialogueVisible || nestedWait) && !explicitNext) || !ui.DialogueWaitingForNext || ui.DialogueRequestId <= 0 ||
                h.DialogueSubsystemPtr == 0 || h.TopUINavWidgetPtr != 0 ||
                ui.ActiveWidgetClass != null || ui.ActiveSubWidgetClass != null)
            {
                _detailZh = "等待无选项对白就绪或窗口关闭";
                return BuildTickOutput(previous, false);
            }
            var line = (h.DialogueSubsystemPtr, ui.DialogueRequestId, explicitNext ? snap.Story!.NextOwner : 0UL);
            if (_lastDialogueNext != line)
            {
                _lastDialogueNext = line;
                _nextAttempts = 0;
            }
            // Dirty UI, cup epochs and animation changes do not grant another attempt.
            if (_nextAttempts > L1MaxRetries ||
                (_nextAttempts > 0 && (now - _lastDialogueNextUtc).TotalMilliseconds < L1StallTimeoutMs) ||
                (now - _lastActionUtc).TotalMilliseconds < MinNativeActionIntervalMs)
                return BuildTickOutput(previous, false);

            _nextAttempts++;
            _lastActionUtc = _lastDialogueNextUtc = now;
            int result = _native.DialogueNext(h.DialogueSubsystemPtr, ui.DialogueRequestId, h.UINavPcPtr);
            _detailZh = $"Chobi Input.Next req={ui.DialogueRequestId} attempt={_nextAttempts} rc={result}";
            if (result <= 0) _native.Log(1, _detailZh);
            return BuildTickOutput(previous, false, result > 0 ? _detailZh : null);
        }

        private SupervisorTickOutput ExecuteNativeActionWithStallGuard(
            AutopilotStatusId prevStatus,
            LiveSnapshot snap,
            DateTime now,
            string actionKey,
            Func<bool> invokeNative,
            string stepDesc,
            bool oneShot = false)
        {
            string progressSig = BuildProgressSignature(snap);
            bool isNewAction = _activeActionKey != actionKey;
            bool progressChanged = _activeActionProgressSig != progressSig;
            // F1 fix (12-14 crash): one-shot widget buttons close/destroy their widget after the first press.
            // Progress-signature churn during that animation must never re-fire the same press on a dying widget.
            if (oneShot && !isNewAction)
            {
                _activeActionProgressSig = progressSig;
                double waitedMs = (now - _activeActionSinceUtc).TotalMilliseconds;
                _status = AutopilotStatusId.Running;
                if (waitedMs < OneShotStallTimeoutMs) return BuildTickOutput(prevStatus, highPriority: false);
                return HandleStallOrEscalate(prevStatus, snap, now, "one_shot_no_transition", $"一次性按钮「{stepDesc}」按下后 {OneShotStallTimeoutMs / 1000} 秒无跃迁，停手等待人工");
            }
            // A different decision key in the same phase right after a one-shot press is usually the same dying widget
            // re-identified through another path (e.g. RACK -> HANDCHOICE fallback). Hold off.
            if (oneShot && isNewAction && snap.Phase == _lastOneShotPhase &&
                (now - _lastOneShotUtc).TotalMilliseconds < OneShotQuietMs)
            {
                _status = AutopilotStatusId.Running;
                return BuildTickOutput(prevStatus, highPriority: false);
            }
            if (isNewAction || progressChanged)
            {
                // Stage 3: When UObject::ProcessEvent delivered a real dirty edge AND we transitioned to a NEW action,
                // fire with 0ms latency! When the actionKey is IDENTICAL (only noisy dialogue/widget progressSig churn),
                // enforce SameActionProgressCooldownMs so a single button/card is never rapid-fire clicked 4x in 40ms.
                double sinceLastMs = (now - _lastActionUtc).TotalMilliseconds;
                if (isNewAction)
                {
                    bool eventDrivenTransition = _activeTickDirtyFlags != 0 && !string.IsNullOrEmpty(_activeActionProgressSig) && progressChanged;
                    if (!eventDrivenTransition && sinceLastMs < MinNativeActionIntervalMs)
                    {
                        _status = AutopilotStatusId.Running;
                        return BuildTickOutput(prevStatus, highPriority: false);
                    }
                }
                else
                {
                    if (sinceLastMs < SameActionProgressCooldownMs)
                    {
                        _status = AutopilotStatusId.Running;
                        return BuildTickOutput(prevStatus, highPriority: false);
                    }
                }

                _activeActionKey = actionKey;
                _activeActionProgressSig = progressSig;
                _activeActionSinceUtc = now;
                _l1RetryCount = 0;

                bool ok = invokeNative();
                _lastActionUtc = now;
                if (oneShot) { _lastOneShotUtc = now; _lastOneShotPhase = snap.Phase; }
                _status = AutopilotStatusId.Running;
                _detailZh = ok ? stepDesc : $"原生调用返回未就绪: {stepDesc}";
                return BuildTickOutput(prevStatus, highPriority: false, executedSummary: ok ? stepDesc : null);
            }

            double elapsedMs = (now - _activeActionSinceUtc).TotalMilliseconds;
            if (elapsedMs < L1StallTimeoutMs)
            {
                _status = AutopilotStatusId.Running;
                return BuildTickOutput(prevStatus, highPriority: false);
            }

            if (_l1RetryCount < L1MaxRetries)
            {
                _l1RetryCount++;
                _activeActionSinceUtc = now;
                bool retryOk = invokeNative();
                _lastActionUtc = now;
                _status = AutopilotStatusId.Running;
                _detailZh = $"L1 原生重试({_l1RetryCount}/{L1MaxRetries})：{stepDesc}";
                return BuildTickOutput(prevStatus, highPriority: false, executedSummary: retryOk ? _detailZh : null);
            }

            return EscalateToL2VisualRescue(
                prevStatus,
                snap,
                now,
                "native_action_stalled",
                $"进程内原生动作「{stepDesc}」连续重试 {L1MaxRetries} 次后画面状态未跃迁，升级 L2 视觉救场");
        }

        private SupervisorTickOutput HandleStallOrEscalate(
            AutopilotStatusId prevStatus,
            LiveSnapshot snap,
            DateTime now,
            string reasonCode,
            string diagnosticZh)
        {
            string sig = $"{reasonCode}|{BuildProgressSignature(snap)}";
            if (_activeActionKey != sig)
            {
                _activeActionKey = sig;
                _activeActionProgressSig = BuildProgressSignature(snap);
                _activeActionSinceUtc = now;
                _l1RetryCount = 0;
                _status = AutopilotStatusId.Running;
                _detailZh = diagnosticZh;
                return BuildTickOutput(prevStatus, highPriority: false);
            }

            if ((now - _activeActionSinceUtc).TotalMilliseconds >= L1StallTimeoutMs)
            {
                return EscalateToL2VisualRescue(prevStatus, snap, now, reasonCode, diagnosticZh);
            }

            _status = AutopilotStatusId.Running;
            _detailZh = diagnosticZh;
            return BuildTickOutput(prevStatus, highPriority: false);
        }

        private SupervisorTickOutput EscalateToL2VisualRescue(
            AutopilotStatusId prevStatus,
            LiveSnapshot snap,
            DateTime now,
            string reasonCode,
            string diagnosticZh)
        {
            // Pure silent in-process solver_autopilot MUST NEVER send screenshots/events to the pet,
            // NEVER touch mouse/keyboard, and NEVER self-lock into permanent Degraded!
            // Instead, back off gently on this single stalled frame and immediately resume once the game state advances.
            if (_config.IsSolverAutopilotMode)
            {
                _activeActionSinceUtc = now.AddMilliseconds(2500);
                _l1RetryCount = 0;
                _status = AutopilotStatusId.Running;
                _detailZh = $"全自动静默退避等待画面变化（{diagnosticZh}）";
                return BuildTickOutput(prevStatus, highPriority: false);
            }

            SyncTimeDilation(1.0f, now);
            if (!_config.EnableVisualRescue)
            {
                DegradeToAdvisor($"{diagnosticZh}（已关闭视觉救场）");
                return BuildTickOutput(prevStatus, highPriority: true);
            }

            _rescueSeq++;
            _activeRescueToken = $"rescue_nat_{snap.Round}_{snap.Turn}_{_rescueSeq}";
            _rescueStalledSig = BuildProgressSignature(snap);
            _rescueStepsUsed = 0;
            _lastRescueActionUtc = now;
            _status = AutopilotStatusId.VisualRescue;
            _detailZh = $"L2 视觉救场已触发：{diagnosticZh}";
            ResetStallTracker();

            return new SupervisorTickOutput(
                _status,
                _detailZh,
                StatusChanged: _status != prevStatus,
                HighPriorityAlert: true,
                NewVisualRescue: new VisualRescueTrigger(
                    RescueToken: _activeRescueToken,
                    ReasonCode: reasonCode,
                    DiagnosticZh: diagnosticZh,
                    StepsUsed: 0,
                    MaxSteps: _config.SafeMaxRescueSteps,
                    Phase: snap.Phase,
                    Round: snap.Round,
                    Turn: snap.Turn));
        }

        private SupervisorTickOutput HandleCoinFlipQte(
            AutopilotStatusId prevStatus,
            LiveSnapshot snap,
            CoinFlipQteHandle qte,
            ulong ascOrActorPtr,
            bool isActor,
            DateTime now)
        {
            string decisionKey = $"COINFLIP|{snap.Round}|{snap.Turn}|{qte.CoinFlipWidgetPtr:X}|{(qte.IsHeavenOrHellQte ? 1 : 0)}";
            // Ordinary autopilot does not choose or inspect a face. Allow time for
            // the intro, then make one blind press. Retry only if input was refused.
            if (!_config.CoinAim)
            {
                if (_ordinaryCoin != decisionKey)
                {
                    _ordinaryCoin = decisionKey;
                    _ordinaryNext = now.AddMilliseconds(Random.Shared.Next(350, 951));
                    _ordinaryAttempts = 0;
                    _ordinarySent = false;
                }
                _status = AutopilotStatusId.Running;
                _detailZh = _ordinarySent ? "普通抛硬币，等结果" : "普通抛硬币，等输入";
                if (!_ordinarySent && _ordinaryAttempts < 5 && now >= _ordinaryNext)
                {
                    _ordinaryAttempts++;
                    _ordinaryNext = now.AddMilliseconds(300);
                    _ordinarySent = _native.SendNextInputEvent(ascOrActorPtr, isActor);
                    if (_ordinarySent)
                        return BuildTickOutput(prevStatus, false, executedSummary: "普通抛硬币，未指定正反面");
                }
                if (!_ordinarySent && _ordinaryAttempts >= 5) _detailZh = "普通抛硬币未就绪，停止重试";
                return BuildTickOutput(prevStatus, false);
            }
            bool defaultFront = _config.IsSolverAutopilotMode && qte.IsHeavenOrHellQte &&
                _pendingCoin is { } planned && planned.Round == snap.Round && planned.Turn == snap.Turn
                ? planned.Intent.WantFront : DecideCoinFlipWantFront(snap, qte);
            string defaultActionId = defaultFront ? "coinflip:front" : "coinflip:back";

            if (_pendingDecision != null && _pendingDecision.DecisionKey != decisionKey)
            {
                ClearPendingDecision();
            }
            if (_approvedDecisionKey != null && _approvedDecisionKey != decisionKey)
            {
                _approvedDecisionKey = null;
                _approvedActionId = null;
            }

            string targetActionId;
            if (_config.IsSolverAutopilotMode)
            {
                targetActionId = defaultActionId;
            }
            else if (_approvedDecisionKey == decisionKey && !string.IsNullOrEmpty(_approvedActionId))
            {
                targetActionId = _approvedActionId;
            }
            else
            {
                if (_pendingDecision == null)
                {
                    var legal = qte.IsHeavenOrHellQte
                        ? new List<LegalActionOption>
                        {
                            new("coinflip:front", "狙击正面·天堂(变为水 -3°)"),
                            new("coinflip:back", "狙击反面·地狱(变为地狱生命之水 +9°)")
                        }
                        : new List<LegalActionOption>
                        {
                            new("coinflip:front", "狙击正面(玩家先手)"),
                            new("coinflip:back", "狙击反面(梵·醺儿先手)")
                        };
                    string token = $"dgr_nat_{snap.Round}_{snap.Turn}_{snap.CupOrderEpoch}_{++_tokenSeq}";
                    _pendingDecision = new PendingDecisionRequest(
                        TurnToken: token,
                        DecisionKey: decisionKey,
                        Phase: snap.Phase,
                        Round: snap.Round,
                        Turn: snap.Turn,
                        CupOrderEpoch: snap.CupOrderEpoch,
                        PromptZh: qte.IsHeavenOrHellQte ? "天堂地狱抛硬币 QTE（60fps 原生精准狙帧）" : "先手抛硬币 QTE（60fps 原生精准狙帧）",
                        LegalActions: legal,
                        FallbackActionId: defaultActionId,
                        WaitForever: _config.IsWaitForeverPolicy,
                        TimeoutMs: _config.IsWaitForeverPolicy ? 0 : Math.Max(3000, _config.PetDecisionTimeoutMs),
                        CreatedUtc: now);
                    _status = AutopilotStatusId.Running;
                    _detailZh = "检测到抛硬币 QTE，等待桌宠选择狙击正/反面";
                    return new SupervisorTickOutput(
                        _status,
                        _detailZh,
                        StatusChanged: _status != prevStatus,
                        HighPriorityAlert: false,
                        NewDecisionRequest: _pendingDecision);
                }

                if (_config.IsWaitForeverPolicy)
                {
                    _status = AutopilotStatusId.Running;
                    return BuildTickOutput(prevStatus, highPriority: false);
                }
                if ((now - _pendingDecision.CreatedUtc).TotalMilliseconds < Math.Max(3000, _config.PetDecisionTimeoutMs))
                {
                    _status = AutopilotStatusId.Running;
                    return BuildTickOutput(prevStatus, highPriority: false);
                }
                targetActionId = _pendingDecision.FallbackActionId ?? defaultActionId;
                _approvedDecisionKey = decisionKey;
                _approvedActionId = targetActionId;
                _pendingDecision = null;
            }

            bool wantFront = !string.Equals(targetActionId, "coinflip:back", StringComparison.OrdinalIgnoreCase);
            string armSig = $"{qte.PaperFlipbookWidgetPtr:X}:{qte.CounterOffset}:{(wantFront ? 1 : 0)}:{ascOrActorPtr:X}";
            if (_coinFlipSnipeArmed && _armedCoinFlipSig == armSig && _firedCoinFlipSig != armSig)
            {
                NativeRuntimeTelemetry rtStats = _native.GetRuntimeStats();
                if (rtStats.CoinFlipSnipeState == 2)
                {
                    _firedCoinFlipSig = armSig;
                }
            }
            if (_firedCoinFlipSig == armSig)
            {
                int lastFrame = _native.GetRuntimeStats().LastSnipedFrame;
                _status = AutopilotStatusId.Running;
                _detailZh = lastFrame >= 0
                    ? $"已完成 60fps 狙帧(命中第 {lastFrame} 帧)，等待抛硬币结算动画结束"
                    : "已完成 60fps 狙帧，等待抛硬币结算动画结束";
                return BuildTickOutput(prevStatus, highPriority: false);
            }
            if (!_coinFlipSnipeArmed || _armedCoinFlipSig != armSig)
            {
                // Exact Kismet frame windows verified from WB_CoinFlip.uasset:
                // Front (Water -3° / Player First): 0..5 or 15..17; Back (Hell +9°): 6..14.
                int minFrame = wantFront ? 0 : 6;
                int maxFrame = wantFront ? 5 : 14;
                int wrapMin = wantFront ? 15 : -1;
                int wrapMax = wantFront ? 17 : -1;
                bool ok = _native.ArmCoinFlipSnipe(
                    qte.PaperFlipbookWidgetPtr,
                    qte.CounterOffset,
                    minFrame,
                    maxFrame,
                    wrapMin,
                    wrapMax,
                    ascOrActorPtr,
                    isActor);
                if (ok)
                {
                    _coinFlipSnipeArmed = true;
                    _armedCoinFlipSig = armSig;
                    _firedCoinFlipSig = string.Empty;
                    string label = qte.IsHeavenOrHellQte
                        ? (wantFront ? "天堂·水(-3°)[0..5/15..17]" : "地狱·生命之水(+9°)[6..14]")
                        : (wantFront ? "正面先手[0..5/15..17]" : "反面后手[6..14]");
                    _status = AutopilotStatusId.Running;
                    _detailZh = $"已启动 60fps 原生狙帧：{label}";
                    return BuildTickOutput(prevStatus, highPriority: false, executedSummary: _detailZh);
                }
            }

            _status = AutopilotStatusId.Running;
            return BuildTickOutput(prevStatus, highPriority: false);
        }

        private void SyncTimeDilation(float desiredRate, DateTime now)
        {
            float clamped = Math.Clamp(desiredRate, 1.0f, 10.0f);
            bool rateChanged = _appliedTimeDilation != clamped;
            bool periodicRefresh = clamped > 1.0f && (now - _lastTimeDilationSyncUtc).TotalMilliseconds >= TimeDilationRefreshMs;
            if (rateChanged || periodicRefresh)
            {
                if (_native.SetTimeDilation(clamped))
                {
                    _appliedTimeDilation = clamped;
                    _lastTimeDilationSyncUtc = now;
                }
            }
        }

        private sealed record NativeDecisionContext(
            string DecisionKey,
            string PromptZh,
            IReadOnlyList<LegalActionOption> LegalActions,
            string DefaultActionId,
            bool IsHandCards = false,
            IReadOnlyList<DiscardBinding>? Discard = null
        );

        private int StoryChoice(LiveSnapshot snap, IReadOnlyList<string> choices, int preferred)
        {
            if (!_config.IsSolverAutopilotMode || snap.Story is not { Challenge: false } scene) return preferred;
            int Find(string label)
            {
                int index = -1;
                for (int i = 0; i < choices.Count; i++)
                    if (choices[i].Trim() == label)
                    {
                        if (index != -1) return -1;
                        index = i;
                    }
                return index;
            }

            // Continuing at a stool can leave an enabled, empty world
            // selector behind E120. Check the three live focus slots and
            // the matching interaction again for this exact menu.
            bool ResumedStool(NativeActionHandles h) =>
                snap.GameLevel==3 && scene.Scripts is [{Asset:"CS_Serach_ConfirmFinishSearch"}] &&
                scene.RunEndings.Length==0 && h is {InteractingSpotId:13,CurrentInteractingObjectPtr:>0,
                    IsSearchEventScene:false} && h.ActiveSearchSpotIds?.Contains(13)==true &&
                snap.Exploration is {IsWinSearch:true,GameLevel:3} bar && EmptyBarSelector(snap,h) &&
                bar.OwnedKeyItems.Count==scene.Keys.Length && scene.Keys.All(bar.OwnedKeyItems.Contains);
            bool Bound() => scene.Scripts is [{ Ptr:>0, Instance:>0, ChoiceBound:true,
                    Command:"BCS_ChobiCommand_WaitChoice" or "BCS_ChobiCommand_WaitChoiceWithHelp" }] &&
                snap.UiFocus is {ActiveWidgetClass:"WB_ChoiseSimple_C", ActiveSubWidgetClass:null or "WB_ChoiseSimple_C",
                    WaitingInputCooldown:false, DialogueWaitingForNext:false} ui &&
                snap.NativeHandles is {TopUINavWidgetPtr:>0, ChoiceButtonCompPtrs:{ } buttons} h &&
                (!ui.ActorSelectionEnabled || ResumedStool(h)) &&
                buttons.Count==choices.Count && ui.ChoiceCount==choices.Count && !buttons.Contains(0UL) &&
                buttons.Distinct().Count()==buttons.Count && choices.All(c=>Find(c.Trim())>=0);

            if (snap.GameLevel==4 && (scene.Has("CS_Battle_Win") || scene.Has("CS_EVENT_230_00") ||
                choices.Any(t=>t.Trim() is "没问题" or "重新考虑")))
            {
                if (!Bound() || choices.Count!=2 || Find("没问题")<0 || Find("重新考虑")<0 ||
                    scene.RunEndings.Length!=0 || scene.GlassResult is not (30 or 40) ||
                    scene.Scripts[0].Command!="BCS_ChobiCommand_WaitChoice" ||
                    scene.Scripts[0].Instance!=_finalInstance || scene.Scripts[0].Asset!=_finalSource ||
                    snap.Round!=_finalRound || (_finalSource!="CS_EVENT_230_00" && scene.Nested!=NestedStory.Final))
                    return -1;
                string? wish = FinalGlass(snap);
                bool verified = wish != null && _finalChoice == wish &&
                    scene.GlassResult == (wish == "封闭地狱" ? 30 : 40);
                return Find(verified ? "没问题" : "重新考虑");
            }
            if (snap.EndingPlan?.IsActive == true || _config.TargetEnding != "none") return preferred;
            if (snap.GameLevel!=3) return preferred;
            bool dual=BothKeys(scene.Keys), qualified=dual && scene.Wins>=3 && scene.Keys.Contains("KEY_GODDESS_FRAGMENT");
            if (scene.Has("CS_EVENT_220_00") || scene.Has("CS_EVENT_200_00") ||
                choices.Any(t=>t.Trim() is "我没事" or "是在硬撑" or "吞下现实的痛苦" or "畏惧现实的痛苦"))
            {
                if (!qualified || !Bound() || choices.Count!=2 || scene.Scripts[0].Command!="BCS_ChobiCommand_WaitChoice" ||
                    scene.Scripts[0].Asset is not ("CS_Serach_ConfirmFinishSearch" or "CS_EVENT_200_00" or "CS_EVENT_220_00"))
                    return -1;
                if (Find("是在硬撑")>=0) return Find("我没事");
                return Find("畏惧现实的痛苦")>=0 ? Find("吞下现实的痛苦") : -1;
            }
            if (scene.Has("CS_EVENT_120_00") || (dual && scene.Has("CS_Serach_ConfirmFinishSearch")) ||
                choices.Any(t=>t.Trim() is "想继续" or "想开门" or "想封闭地狱"))
            {
                if (!dual || !Bound() || scene.Scripts[0].Asset is not ("CS_EVENT_120_00" or "CS_Serach_ConfirmFinishSearch") ||
                    choices.Any(c=>c.Trim() is not ("想继续" or "想开门" or "想封闭地狱" or "继续探索" or "陪我喝一杯")) ||
                    Find("想继续")<0 || Find("继续探索")<0 ||
                    (Find("陪我喝一杯")>=0)!=(scene.Scripts[0].Command=="BCS_ChobiCommand_WaitChoiceWithHelp")) return -1;
                // E200 checks the CURRENT fragment. A previous unlock can expose
                // the same choice without it, in which case it leads to END08.
                int close = Find("想封闭地狱");
                if (close >= 0 && qualified) return close;
                return Find("想继续");
            }
            return preferred;
        }

        private NativeDecisionContext? BuildDecisionContext(LiveSnapshot snap, NativeActionHandles handles,
            bool? allowSearch = null, HashSet<int>? visited = null)
        {
            // 0. Highest-priority interactive modal: Hand-Limit Discard Mode (WB_MainGame_BeforeStart_V2_C bDiscardMode=true)
            // Can trigger during DrawCard, SelectTrickCard, or after Bar/Soul rewards; MUST resolve before any other action!
            if (handles.HandCardsDiscardMode &&
                (handles.HandCardsWidgetPtr != 0 || handles.DuelButtonCompPtr != 0 || handles.HandCardWidgets is { Count: > 0 }))
            {
                return BuildDiscardDecisionContext(snap, handles);
            }

            // WB_ChoiseSimple_C after the silver key is a story choice even while the
            // interacting object still resolves to the silver soul. Preserve legacy
            // non-native previews only for their explicit popup classes.
            bool legacySoulPopup = handles.SearchBinding == null && !handles.SearchPlayerPossessed &&
                (snap.UiFocus?.ActiveSubWidgetClass ?? snap.UiFocus?.ActiveWidgetClass) is
                    "BCS_SoulPopup" or "BCS_ChoiceListWidget" or "BCS_HandChoiceWidget";
            bool soulOffer = snap.Phase == "bar_exploration" && snap.Exploration?.ActiveSoulChoice != null &&
                (handles.IsSoulHandChoice(snap.UiFocus) || legacySoulPopup);
            if (!soulOffer && snap.UiFocus is { ChoiceCount: > 0, ChoiceTexts: { Count: > 0 } choices })
            {
                var opts = new List<LegalActionOption>(choices.Count);
                for (int i = 0; i < choices.Count; i++)
                {
                    opts.Add(new LegalActionOption($"choice:{i}", choices[i]));
                }
                int defaultIdx = AutopilotGuardrails.PreferredChoiceIndex(snap.EndingPlan, choices);
                if (handles.SearchPlayerPossessed && snap.EndingPlan?.IsActive != true &&
                    (snap.UiFocus.ActiveSubWidgetClass ?? snap.UiFocus.ActiveWidgetClass) == "WB_ChoiseSimple_C")
                {
                    for (int i = 0; i < choices.Count; i++)
                        if (choices[i].Contains("和梵一决胜负", StringComparison.Ordinal)) { defaultIdx = i; break; }
                }

                defaultIdx = StoryChoice(snap, choices, defaultIdx);
                if (defaultIdx >= 0 && ToastOption(snap) is string toastId)
                    defaultIdx = opts.FindIndex(o => o.ActionId == toastId);
                string sig = string.Join("|", choices);
                return new NativeDecisionContext(
                    DecisionKey: $"CHOICE|{snap.Round}|{snap.Turn}|{defaultIdx}|{sig}",
                    PromptZh: $"选项弹窗({choices.Count}项)：{string.Join(" / ", choices)}",
                    LegalActions: opts,
                    DefaultActionId: defaultIdx >= 0 ? $"choice:{defaultIdx}" : "");
            }

            // 2. Bottle Rack Setup
            if (snap.InMatch && snap.Phase == "bottle_rack_setup" && snap.RackPreview != null &&
                (handles.HandChoiceLeftCompPtr != 0 || handles.HandChoiceRightCompPtr != 0))
            {
                var opts = new List<LegalActionOption>
                {
                    new("rack:confirm", "确认当前酒池"),
                    new("rack:reroll", $"花{snap.RackPreview.RerollCoinCost}币更改酒池")
                };
                string defId = snap.SolverTopK?.FirstOrDefault(c => c.ActionId is "rack:confirm" or "rack:reroll")?.ActionId ?? "rack:confirm";
                string deckSig = string.Join(",", snap.RackPreview.Bottles.Select(b => b.BottleId));
                return new NativeDecisionContext(
                    DecisionKey: $"RACK|{snap.Round}|{snap.Turn}|{snap.RackPreview.RerollsUsedThisTurn}|{deckSig}",
                    PromptZh: $"选酒架确认(更改费{snap.RackPreview.RerollCoinCost}币)",
                    LegalActions: opts,
                    DefaultActionId: defId);
            }

            // 3. Femme Rule Suggestion
            if (snap.InMatch && snap.Phase == "femme_rule_reveal" && snap.RuleSuggestion != null &&
                (handles.HandChoiceLeftCompPtr != 0 || handles.HandChoiceRightCompPtr != 0))
            {
                var rule = snap.RuleSuggestion;
                bool canChange = AutopilotGuardrails.CanRerollRule(snap) && handles.HandChoiceLeftCompPtr != 0;
                var opts = new List<LegalActionOption>();
                if (handles.HandChoiceRightCompPtr != 0)
                    opts.Add(new("rule:accept", $"接受梵诡「{rule.PrimaryRule.DisplayNameZh}」"));
                if (canChange) opts.Add(new("rule:reroll", $"花{rule.ChangeCoinCost}币更改梵诡"));
                string? defId = snap.SolverTopK?.Select(c => AutopilotGuardrails.CanonicalActionId(c.ActionId))
                    .FirstOrDefault(id => opts.Any(o => o.ActionId == id)) ?? opts.FirstOrDefault(o => o.ActionId == "rule:accept")?.ActionId;
                if (defId == null) return null;
                return new NativeDecisionContext(
                    DecisionKey: $"RULE|{snap.Round}|{snap.Turn}|{AutopilotGuardrails.RuleOfferKey(rule)}|{canChange}|{handles.HandChoiceRightCompPtr != 0}",
                    PromptZh: $"梵诡提议「{rule.PrimaryRule.DisplayNameZh}」" + (canChange ? $"(更改费{rule.ChangeCoinCost}币)" : "(不可更改)"),
                    LegalActions: opts,
                    DefaultActionId: defId);
            }

            // 3b. Fallback in-match HandChoiceWidget (WB_Choise_C) when live Left/Right handles are present
            // during bottle_rack_setup / femme_rule_reveal even if RackPreview/RuleSuggestion metadata wasn't populated.
            if (snap.InMatch &&
                snap.Phase is "bottle_rack_setup" or "femme_rule_reveal" &&
                snap.UiFocus?.ActorSelectionEnabled != true &&
                !snap.PlayerBusted &&
                !snap.FemmeBusted &&
                (snap.Phase == "femme_rule_reveal" || handles.HandChoiceLeftCompPtr != 0) &&
                handles.HandChoiceRightCompPtr != 0)
            {
                bool isRule = snap.Phase == "femme_rule_reveal";
                string confirmId = isRule ? "rule:accept" : "rack:confirm";
                var opts = new List<LegalActionOption>
                {
                    new(confirmId, isRule ? "接受当前规则（就是它了）" : "确认当前选择（就是它了）")
                };
                // Without a rule preview the price and permission to reroll are unknown.
                if (!isRule) opts.Add(new("rack:reroll", "更改选择"));
                string defId = snap.SolverTopK?.FirstOrDefault(c => opts.Any(o => o.ActionId == c.ActionId))?.ActionId ?? confirmId;
                return new NativeDecisionContext(
                    DecisionKey: $"HANDCHOICE|{snap.Round}|{snap.Turn}|{snap.Phase}|{handles.TopUINavWidgetPtr:X}",
                    PromptZh: "二选一确认面板(WB_Choise_C)",
                    LegalActions: opts,
                    DefaultActionId: defId);
            }

            // 4. Bar Exploration active Soul Choice popup
            if (soulOffer && snap.Exploration?.ActiveSoulChoice is { } sc &&
                (handles.HandChoiceLeftCompPtr != 0 || handles.HandChoiceRightCompPtr != 0 || handles.UINavPcPtr != 0))
            {
                var opts = new List<LegalActionOption>();
                if (sc.CanAcquire && !sc.AlreadyOwned) opts.Add(new LegalActionOption("soul:acquire", $"获取「{sc.NameZh}」({sc.EffectiveCoinCost}币)"));
                opts.Add(new LegalActionOption("soul:skip", $"放弃「{sc.NameZh}」"));
                string? defId = snap.SolverTopK is { Count: > 0 } ranked
                    ? AutopilotGuardrails.CanonicalActionId(ranked[0].ActionId) : null;
                if (defId == null || !opts.Any(o => o.ActionId == defId)) return null;
                return new NativeDecisionContext(
                    DecisionKey: $"SOUL|{snap.Round}|{sc.SoulKey}|{sc.EffectiveCoinCost}|{snap.PlayerCoins}|{sc.CanAcquire}|{defId}",
                    PromptZh: $"灵魂选择「{sc.NameZh}」({sc.EffectiveCoinCost}币)",
                    LegalActions: opts,
                    DefaultActionId: defId);
            }

            // 5a. Authoritative Stage 1: Hand Cards / Trick Phase (GA_MainGameState_SelectTrickCard / WB_MainGame_BeforeStart_V2_C)
            // Player MUST either click a clickable WB_MainGame_SkillCard_C OR click bottom-right 「对决」 (WB_ChoiseHandItem_Right)
            // to enter Stage 2 (GA_MainGameState_SelectGlassPlayer). NEVER click 3D glasses during SelectTrickCard!
            bool hasTargetedSkillGlass = ResolveTargetedSkillRuleId(handles.ActiveSkillSelectGlassClass) != null;
            bool isSelectTrickCardPhase =
                snap.InMatch &&
                !snap.PlayerBusted &&
                !snap.FemmeBusted &&
                !hasTargetedSkillGlass &&
                (handles.ActiveMainGameStatePhase == 1 ||
                 (handles.ActiveMainGameStateClass?.Contains("SelectTrickCard", StringComparison.OrdinalIgnoreCase) == true) ||
                 (handles.ActiveMainGameStatePhase == 0 && handles.ActiveMainGameStateClass == null &&
                  handles.HandCardsWidgetPtr != 0 && handles.DuelButtonCompPtr != 0));

            if (isSelectTrickCardPhase)
            {
                if (handles.HandCardsDiscardMode)
                {
                    return BuildDiscardDecisionContext(snap, handles);
                }

                var clickableTrickOpts = new List<LegalActionOption>();
                var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                if (snap.SolverTopK != null)
                {
                    foreach (SolverAdviceItem adv in snap.SolverTopK)
                    {
                        if (!adv.ActionId.StartsWith("trick:", StringComparison.OrdinalIgnoreCase)) continue;
                        if (!seen.Add(adv.ActionId)) continue;
                        ParseTrickAction(adv.ActionId, out string ruleId, out int? skillItemId, out _);
                        bool hasClickableTarget = ResolveHandCardWidgetClickPtr(handles.HandCardWidgets, ruleId, skillItemId) != 0 ||
                                                  (handles.HandCardWidgets == null && ResolveSkillCardActorPtr(handles.SkillCardActors, ruleId, skillItemId) != 0);
                        if (hasClickableTarget)
                        {
                            clickableTrickOpts.Add(new LegalActionOption(adv.ActionId, adv.LabelZh, adv.WinProb, adv.ImmediateBustProb, adv.ReasonZh));
                        }
                    }
                }

                bool topIsClickableTrick =
                    snap.SolverTopK is { Count: > 0 } &&
                    snap.SolverTopK[0].ActionId.StartsWith("trick:", StringComparison.OrdinalIgnoreCase) &&
                    clickableTrickOpts.Any(o => string.Equals(o.ActionId, snap.SolverTopK[0].ActionId, StringComparison.OrdinalIgnoreCase));

                var opts = new List<LegalActionOption>(clickableTrickOpts.Count + 1);
                if (topIsClickableTrick)
                {
                    opts.AddRange(clickableTrickOpts);
                    if (handles.DuelButtonCompPtr != 0)
                    {
                        opts.Add(new LegalActionOption("turn:duel", "点击右下角「对决」进入选杯环节"));
                    }
                }
                else
                {
                    if (handles.DuelButtonCompPtr != 0)
                    {
                        opts.Add(new LegalActionOption("turn:duel", "点击右下角「对决」进入选杯环节"));
                    }
                    opts.AddRange(clickableTrickOpts);
                }

                if (opts.Count == 0) return null;
                return new NativeDecisionContext(
                    DecisionKey: $"HANDCARDS|{snap.Round}|{snap.Turn}|{snap.CupOrderEpoch}|{snap.PlayerDrunk}|{snap.PlayerTricks.Count}|{handles.HandCardsWidgetPtr:X}",
                    PromptZh: $"手牌酒诡环节(第{snap.Round}轮第{snap.Turn}回合)",
                    LegalActions: opts,
                    DefaultActionId: opts[0].ActionId,
                    IsHandCards: true);
            }

            // 5b. Authoritative Stage 2: Player Cup Selection Phase (GA_MainGameState_SelectGlassPlayer)
            // Hand cards are already closed (or skipped when empty) -> ONLY drink:cup_N on registered glasses!
            // Note: Passive GA_SkillEffect_SelectGlassTwice / _Fam stay active on ASC during SelectGlassPlayer,
            // so we check !hasTargetedSkillGlass (NOT handles.ActiveSkillSelectGlassClass == null)!
            bool isSelectGlassPlayerPhase =
                snap.InMatch &&
                !snap.PlayerBusted &&
                !snap.FemmeBusted &&
                !hasTargetedSkillGlass &&
                IsPlayerGlassPhase(handles);

            if (isSelectGlassPlayerPhase)
            {
                if (snap.UiFocus?.ActorSelectionEnabled != true) return null;
                HashSet<int>? regCups = handles.RegisteredCupSlots is { Count: > 0 }
                    ? new HashSet<int>(handles.RegisteredCupSlots)
                    : null;

                var opts = new List<LegalActionOption>();
                var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                if (snap.SolverTopK != null)
                {
                    foreach (SolverAdviceItem adv in snap.SolverTopK)
                    {
                        if (!adv.ActionId.StartsWith("drink:cup_", StringComparison.OrdinalIgnoreCase)) continue;
                        if (!int.TryParse(adv.ActionId.Substring("drink:cup_".Length), out int slot)) continue;
                        if (regCups != null && !regCups.Contains(slot)) continue;
                        if (snap.CupPosteriors.Any(c => c.SlotIndex == slot && c.Consumed)) continue;
                        if (seen.Add(adv.ActionId))
                        {
                            opts.Add(new LegalActionOption(adv.ActionId, adv.LabelZh, adv.WinProb, adv.ImmediateBustProb, adv.ReasonZh));
                        }
                    }
                }
                bool wantStrongCup = snap.PlayerRedirectGainToOpponent ||
                                     snap.IsReverseGlassSelect ||
                                     snap.EndingPlan?.Objective == TacticalObjective.LoseHeavyBust;
                IEnumerable<CupPosterior> fallbackCups = snap.CupPosteriors
                    .Where(c => !c.Consumed && (regCups == null || regCups.Contains(c.SlotIndex)));
                fallbackCups = wantStrongCup
                    ? fallbackCups.OrderByDescending(c => c.ExpectedEffectiveProof)
                    : fallbackCups.OrderBy(c => c.BustProbIfSelfDrinks).ThenBy(c => c.ExpectedEffectiveProof);
                foreach (var cup in fallbackCups)
                {
                    string aid = $"drink:cup_{cup.SlotIndex}";
                    if (seen.Add(aid))
                    {
                        opts.Add(new LegalActionOption(aid, $"喝{FormatCupPos(cup.SlotIndex, snap.SlotLabels)}", null, cup.BustProbIfSelfDrinks));
                    }
                }
                if (opts.Count == 0) return null;
                return new NativeDecisionContext(
                    DecisionKey: $"GLASS|{snap.Round}|{snap.Turn}|{snap.CupOrderEpoch}|{snap.PlayerDrunk}|{snap.CupPosteriors.Count(c => !c.Consumed)}",
                    PromptZh: $"选杯饮酒环节(第{snap.Round}轮第{snap.Turn}回合)",
                    LegalActions: opts,
                    DefaultActionId: opts[0].ActionId);
            }

            // 5c. Legacy fallback (unit tests / synthetic snapshots without ASC state ability metadata)
            if (handles.ActiveMainGameStateClass == null &&
                handles.ActiveMainGameStatePhase == 0 &&
                handles.HandCardsWidgetPtr == 0 &&
                snap.InMatch &&
                snap.Phase == "trick_and_drink" &&
                snap.CurrentActor == "player" &&
                !snap.PlayerBusted &&
                !snap.FemmeBusted &&
                snap.UiFocus?.ActorSelectionEnabled == true)
            {
                var opts = new List<LegalActionOption>();
                var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                if (snap.SolverTopK != null)
                {
                    foreach (SolverAdviceItem adv in snap.SolverTopK)
                    {
                        if (seen.Add(adv.ActionId))
                        {
                            opts.Add(new LegalActionOption(adv.ActionId, adv.LabelZh, adv.WinProb, adv.ImmediateBustProb, adv.ReasonZh));
                        }
                    }
                }
                foreach (var cup in snap.CupPosteriors.Where(c => !c.Consumed))
                {
                    string aid = $"drink:cup_{cup.SlotIndex}";
                    if (seen.Add(aid))
                    {
                        opts.Add(new LegalActionOption(aid, $"喝{FormatCupPos(cup.SlotIndex, snap.SlotLabels)}", null, cup.BustProbIfSelfDrinks));
                    }
                }
                if (opts.Count == 0) return null;
                return new NativeDecisionContext(
                    DecisionKey: $"TABLE|{snap.Round}|{snap.Turn}|{snap.CupOrderEpoch}|{snap.PlayerDrunk}|{snap.PlayerTricks.Count}|{snap.CupPosteriors.Count(c => !c.Consumed)}",
                    PromptZh: $"牌桌决策(第{snap.Round}轮第{snap.Turn}回合)",
                    LegalActions: opts,
                    DefaultActionId: opts[0].ActionId);
            }

            // 6. 3D Bar Exploration zero-walking spot selection (no active popup, no event scene)
            if (snap.Phase == "bar_exploration" &&
                snap.Exploration is { ActiveSoulChoice: null } exp &&
                handles.SearchModeSubsystemPtr != 0 &&
                !handles.IsSearchEventScene &&
                handles.CurrentInteractingObjectPtr == 0 &&
                (allowSearch ?? snap.UiFocus?.DialogueVisible != true))
            {
                var opts = new List<LegalActionOption>();
                var seenSpots = new HashSet<int>();
                HashSet<int>? activeSet = handles.ActiveSearchSpotIds != null && handles.ActiveSearchSpotIds.Count > 0
                    ? new HashSet<int>(handles.ActiveSearchSpotIds)
                    : null;

                void TryAddSpot(int spotId, string labelZh, string? reasonZh = null)
                {
                    if (spotId <= 0 || spotId > 255 || visited?.Contains(spotId) == true || !seenSpots.Add(spotId)) return;
                    if (visited != null && _unavailableSpots.Contains(spotId)) return;
                    if (activeSet != null && !activeSet.Contains(spotId)) return;
                    opts.Add(new LegalActionOption($"search:spot_{spotId}", labelZh, ReasonZh: reasonZh));
                }

                // Priority 1: EndingRoutePlanner explicit PrioritySpotId (e.g. BackRoomDoor Spot 2, DoorToBar Spot 15, Paintings 32/19/31)
                if (snap.EndingPlan is { IsActive: true, PrioritySpotId: > 0 } plan)
                {
                    int ps = plan.PrioritySpotId.Value;
                    TryAddSpot(ps, $"直达目标点「{GameCatalog.FormatInteractSpotNameZh(ps)}」", plan.NextActionZh);
                }

                // Priority 2: Ranked radar targets (free Black Rabbits first, then affordable souls when search count > 0)
                if (exp.RadarTargets != null)
                {
                    foreach (SearchRadarTarget t in exp.RadarTargets)
                    {
                        if (_config.RouteH3 && t.IsCursed && exp.OwnedCursedSoulCount >= 2) continue;
                        bool isRabbit = string.Equals(t.TargetKind, "rabbit", StringComparison.OrdinalIgnoreCase);
                        if (!isRabbit && exp.RemainingSearchCount <= 0) continue;
                        if (!isRabbit && snap.PlayerCoins >= 0 && t.EffectiveCoinCost > snap.PlayerCoins) continue;
                        TryAddSpot(t.SpotId, $"直达「{t.SpotLabelZh}→{t.SoulNameZh}」", t.RecommendReasonZh);
                        if (opts.Count >= (_config.RouteH3 ? 64 : 5)) break;
                    }
                }

                if (opts.Count > 0)
                {
                    return new NativeDecisionContext(
                        DecisionKey: $"SEARCH|{snap.Round}|{exp.RemainingSearchCount}|{snap.PlayerCoins}|{string.Join(",", opts.Select(o => o.ActionId))}",
                        PromptZh: $"3D 酒吧探索直调(剩{exp.RemainingSearchCount}/{exp.MaxSearchCount}次)",
                        LegalActions: opts,
                        DefaultActionId: opts[0].ActionId);
                }
            }

            return null;
        }

        internal static void ParseTrickAction(string actionId, out string ruleId, out int? skillItemId, out int? targetCupSlot)
        {
            ruleId = string.Empty;
            skillItemId = null;
            targetCupSlot = null;
            if (!actionId.StartsWith("trick:", StringComparison.OrdinalIgnoreCase)) return;

            string body = actionId.Substring("trick:".Length);
            int atIdx = body.IndexOf('@');
            if (atIdx >= 0)
            {
                string targetPart = body.Substring(atIdx + 1);
                if (targetPart.StartsWith("cup_", StringComparison.OrdinalIgnoreCase) &&
                    int.TryParse(targetPart.Substring(4), out int slot))
                {
                    targetCupSlot = slot;
                }
                body = body.Substring(0, atIdx);
            }

            int hashIdx = body.IndexOf('#');
            if (hashIdx >= 0)
            {
                ruleId = body.Substring(0, hashIdx);
                string inst = body.Substring(hashIdx + 1);
                // InstanceId format: sk_<handIdx>_<skillItemId>
                string[] parts = inst.Split('_');
                if (parts.Length >= 3 && int.TryParse(parts[2], out int sid))
                {
                    skillItemId = sid;
                }
            }
            else
            {
                ruleId = body;
            }
        }

        internal static bool IsNonInteractiveMainGameState(string? cls)
        {
            if (string.IsNullOrWhiteSpace(cls)) return false;
            return cls.Contains("ShuffleDrinksOnBoard", StringComparison.OrdinalIgnoreCase) ||
                   cls.Contains("SelectGlassBartender", StringComparison.OrdinalIgnoreCase) ||
                   cls.Contains("1stCheers", StringComparison.OrdinalIgnoreCase) ||
                   cls.Contains("Cheer", StringComparison.OrdinalIgnoreCase) ||
                   cls.Contains("SelectedGlassBoth", StringComparison.OrdinalIgnoreCase) ||
                   cls.Contains("Bust", StringComparison.OrdinalIgnoreCase) ||
                   cls.Contains("DrawCard", StringComparison.OrdinalIgnoreCase) ||
                   cls.Contains("ReduceAlcohol", StringComparison.OrdinalIgnoreCase) ||
                   cls.Contains("Ending", StringComparison.OrdinalIgnoreCase) ||
                   cls.Contains("GameOver", StringComparison.OrdinalIgnoreCase) ||
                   cls.StartsWith("GA_MainGameState_Start", StringComparison.OrdinalIgnoreCase);
        }

        private static NativeDecisionContext? BuildDiscardDecisionContext(LiveSnapshot snap, NativeActionHandles handles)
        {
            if (!handles.HandCardsDiscardMode || handles.HandCardWidgets == null || handles.HandCardWidgets.Count == 0)
            {
                return null;
            }

            IReadOnlyList<HandCardWidgetHandle> widgets = handles.HandCardWidgets;
            int required = handles.DiscardRequiredCount > 0
                ? Math.Min(handles.DiscardRequiredCount, widgets.Count)
                : Math.Min(Math.Max(0, snap.PlayerHandOverflowCount), widgets.Count);
            if (required <= 0)
            {
                return null;
            }

            // Build 1-to-1 TrickCardInstance list aligned by EXACT DataAssetPtr pointer identity with live WB_MainGame_SkillCard widgets
            // (fallback to RuleId matching only for synthetic unit-test snapshots whose DataAssetPtr == 0).
            var usedSnapIndices = new HashSet<int>();
            var alignedCards = new List<TrickCardInstance>(widgets.Count);
            for (int i = 0; i < widgets.Count; i++)
            {
                HandCardWidgetHandle w = widgets[i];
                TrickCardInstance? matched = null;
                if (w.DataAssetPtr != 0)
                {
                    for (int s = 0; s < snap.PlayerTricks.Count; s++)
                    {
                        if (usedSnapIndices.Contains(s)) continue;
                        TrickCardInstance t = snap.PlayerTricks[s];
                        if (t.DataAssetPtr != 0 && t.DataAssetPtr == w.DataAssetPtr)
                        {
                            usedSnapIndices.Add(s);
                            matched = t;
                            break;
                        }
                    }
                }
                if (matched == null)
                {
                    for (int s = 0; s < snap.PlayerTricks.Count; s++)
                    {
                        if (usedSnapIndices.Contains(s)) continue;
                        TrickCardInstance t = snap.PlayerTricks[s];
                        if (w.DataAssetPtr != 0 && t.DataAssetPtr != 0 && t.DataAssetPtr != w.DataAssetPtr) continue;
                        if (w.IsFaceDown != t.IsFaceDown) continue;
                        if (!w.IsFaceDown && !string.Equals(w.RuleId, t.RuleId, StringComparison.OrdinalIgnoreCase)) continue;
                        usedSnapIndices.Add(s);
                        matched = t;
                        break;
                    }
                }

                if (matched == null)
                {
                    if (w.IsFaceDown)
                    {
                        matched = new TrickCardInstance($"dw_{i}_facedown", "facedown_hidden", "背面酒诡卡(障眼洗牌)", IsFaceDown: true, DataAssetPtr: w.DataAssetPtr);
                    }
                    else
                    {
                        TrickDefinition? def = w.SkillItemId > 0 ? GameCatalog.FindTrick(w.SkillItemId) : GameCatalog.FindTrick(w.RuleId ?? string.Empty);
                        bool isPassive = def?.IsPassiveStatus == true;
                        int lv = def != null && def.PassiveFixedLevel > 0 ? def.PassiveFixedLevel : 1;
                        string rid = def?.RuleId ?? w.RuleId ?? $"skill_{w.SkillItemId}";
                        string nameZh = def != null ? $"{def.NameZh} {GameCatalog.FormatLevelLabel(lv)}" : rid;
                        matched = new TrickCardInstance($"dw_{i}_{w.SkillItemId}", rid, nameZh, Level: lv, UnlockedLevel: lv, IsPassive: isPassive, DataAssetPtr: w.DataAssetPtr);
                    }
                }
                alignedCards.Add(matched);
            }

            var discardState = new TableState(
                RoundIndex: snap.Round,
                TurnIndex: snap.Turn,
                CupOrderEpoch: snap.CupOrderEpoch,
                Phase: TurnPhase.TrickAndDrink,
                CurrentActor: Seat.Player,
                Player: new SeatState(
                    Seat.Player,
                    snap.PlayerDrunk,
                    snap.PlayerCap,
                    snap.PlayerCoins,
                    alignedCards,
                    GlassesDrunkThisMatch: snap.PlayerGlassesDrunkThisMatch,
                    DemonsLiverReduction: snap.PlayerLiverReduction,
                    BadBuzzAddition: snap.PlayerBadBuzzAddition),
                Femme: new SeatState(Seat.Femme, snap.FemmeDrunk, snap.FemmeCap, -1),
                ActiveRule: snap.ActiveRule,
                RemainingPool: snap.RemainingPool,
                Cups: Array.Empty<CupSlot>(),
                ComboRules: snap.ComboRules,
                OverkillMargin: snap.OverkillMargin,
                TrickTaxCoinCost: snap.TrickTaxCoinCost,
                RequiredAlcoholAddition: snap.RequiredAlcoholAddition,
                RequiredAlcoholMultiplier: snap.RequiredAlcoholMultiplier,
                SoulRequiredAlcoholOffset: snap.SoulRequiredAlcoholOffset,
                PukeyKissUsedThisRound: snap.SolverTable?.PukeyKissUsedThisRound == true,
                PlayerHandLimit: snap.PlayerHandLimit > 0 ? snap.PlayerHandLimit : Math.Max(1, widgets.Count - required),
                PlayerBaseHandLimit: snap.PlayerBaseHandLimit,
                PlayerSoulHandLimitBonus: snap.PlayerSoulHandLimitBonus,
                DiscardRewardCoinsPerCard: snap.DiscardRewardCoinsPerCard);

            DiscardPlan plan = ExpectiminimaxSolver.EvaluateDiscardPlan(discardState, required, snap.EndingPlan);

            // Resolve exact target widget indices with anti-oscillation for equivalent duplicate cards:
            // if a duplicate copy of the same (RuleId, IsFaceDown, Level) is already selected in DiscardSelector,
            // keep it selected instead of deselecting it to pick a twin copy.
            var needBySig = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
            foreach (DiscardCardCandidate c in plan.RankedDiscardFirst)
            {
                if (!c.RecommendDiscard) continue;
                TrickCardInstance card = alignedCards[c.HandIndex];
                string sig = $"{card.RuleId}|{(card.IsFaceDown ? 1 : 0)}|{card.EffectiveUnlockedLevel}|{(card.IsPassive ? 1 : 0)}";
                needBySig[sig] = needBySig.TryGetValue(sig, out int cnt) ? cnt + 1 : 1;
            }

            var targetIndices = new HashSet<int>();
            // Pass A: keep already-selected cards whose signature is needed
            for (int i = 0; i < widgets.Count && targetIndices.Count < required; i++)
            {
                if (!widgets[i].IsSelectedForDiscard) continue;
                TrickCardInstance card = alignedCards[i];
                string sig = $"{card.RuleId}|{(card.IsFaceDown ? 1 : 0)}|{card.EffectiveUnlockedLevel}|{(card.IsPassive ? 1 : 0)}";
                if (needBySig.TryGetValue(sig, out int rem) && rem > 0)
                {
                    targetIndices.Add(i);
                    needBySig[sig] = rem - 1;
                }
            }

            // Pass B: fill remaining target slots from lowest KeepValue unselected cards matching needed signatures
            foreach (DiscardCardCandidate c in plan.RankedDiscardFirst)
            {
                if (targetIndices.Count >= required) break;
                if (targetIndices.Contains(c.HandIndex)) continue;
                TrickCardInstance card = alignedCards[c.HandIndex];
                string sig = $"{card.RuleId}|{(card.IsFaceDown ? 1 : 0)}|{card.EffectiveUnlockedLevel}|{(card.IsPassive ? 1 : 0)}";
                if (needBySig.TryGetValue(sig, out int rem) && rem > 0)
                {
                    targetIndices.Add(c.HandIndex);
                    needBySig[sig] = rem - 1;
                }
            }

            // Safety fallback if any slots still unfilled
            foreach (DiscardCardCandidate c in plan.RankedDiscardFirst)
            {
                if (targetIndices.Count >= required) break;
                targetIndices.Add(c.HandIndex);
            }

            int selectedCount = 0;
            ulong selectedMask = 0;
            int wrongSelectedIdx = -1;
            for (int i = 0; i < widgets.Count; i++)
            {
                if (widgets[i].IsSelectedForDiscard)
                {
                    selectedCount++;
                    if (i < 63) selectedMask |= 1UL << i;
                    if (!targetIndices.Contains(i) && wrongSelectedIdx < 0)
                    {
                        wrongSelectedIdx = i;
                    }
                }
            }

            int nextSelectIdx = -1;
            foreach (DiscardCardCandidate c in plan.RankedDiscardFirst)
            {
                if (targetIndices.Contains(c.HandIndex) && !widgets[c.HandIndex].IsSelectedForDiscard)
                {
                    nextSelectIdx = c.HandIndex;
                    break;
                }
            }

            bool canTriggerConfirm = handles.HandCardsWidgetPtr != 0 || handles.DuelButtonCompPtr != 0;
            bool readyToConfirm =
                wrongSelectedIdx < 0 &&
                nextSelectIdx < 0 &&
                selectedCount == required &&
                handles.DiscardCanConfirm &&
                canTriggerConfirm;

            var opts = new List<LegalActionOption>(widgets.Count + 1);
            string defaultActionId;
            if (wrongSelectedIdx >= 0)
            {
                string nm = alignedCards[wrongSelectedIdx].DisplayNameZh;
                defaultActionId = $"discard:toggle_{wrongSelectedIdx}";
                opts.Add(new LegalActionOption(defaultActionId, $"#{wrongSelectedIdx + 1}/{widgets.Count}「{nm}」", ReasonZh: "改选保留价值更低的冗余/负面卡"));
            }
            else if (readyToConfirm)
            {
                defaultActionId = "discard:confirm";
                opts.Add(new LegalActionOption(defaultActionId, $"确认弃牌({selectedCount}/{required})", ReasonZh: plan.SummaryZh));
            }
            else if (nextSelectIdx >= 0)
            {
                DiscardCardCandidate? cand = plan.RankedDiscardFirst.FirstOrDefault(x => x.HandIndex == nextSelectIdx);
                string nm = alignedCards[nextSelectIdx].DisplayNameZh;
                defaultActionId = $"discard:toggle_{nextSelectIdx}";
                opts.Add(new LegalActionOption(defaultActionId, $"#{nextSelectIdx + 1}/{widgets.Count}「{nm}」({selectedCount + 1}/{required})", ReasonZh: cand?.ReasonZh ?? plan.SummaryZh));
            }
            else
            {
                return null;
            }

            foreach (DiscardCardCandidate c in plan.RankedDiscardFirst)
            {
                string aid = $"discard:toggle_{c.HandIndex}";
                if (opts.Any(o => string.Equals(o.ActionId, aid, StringComparison.OrdinalIgnoreCase))) continue;
                bool isSel = widgets[c.HandIndex].IsSelectedForDiscard;
                opts.Add(new LegalActionOption(aid, $"{(isSel ? "取消勾选" : "勾选弃置")} #{c.HandIndex + 1}/{widgets.Count}「{c.DisplayNameZh}」", ReasonZh: c.ReasonZh));
            }
            if (handles.DiscardCanConfirm && canTriggerConfirm &&
                opts.All(o => !string.Equals(o.ActionId, "discard:confirm", StringComparison.OrdinalIgnoreCase)))
            {
                opts.Add(new LegalActionOption("discard:confirm", $"确认弃牌({selectedCount}/{required})", ReasonZh: plan.SummaryZh));
            }

            return new NativeDecisionContext(
                DecisionKey: $"DISCARD|{snap.Round}|{snap.Turn}|{required}|{selectedMask:X}|{handles.HandCardsWidgetPtr:X}",
                PromptZh: $"手牌超限弃牌({widgets.Count}/{plan.HandLimit}，已选{selectedCount}/{required})",
                LegalActions: opts,
                DefaultActionId: defaultActionId,
                Discard: usedSnapIndices.Count == widgets.Count && widgets.Count == snap.PlayerTricks.Count &&
                    widgets.Select((w, i) => w.DataAssetPtr != 0 && w.DataAssetPtr == alignedCards[i].DataAssetPtr &&
                        !w.IsFaceDown && w.RuleId == alignedCards[i].RuleId && w.WidgetPtr != 0).All(ok => ok)
                    ? alignedCards.Select((c,i) => new DiscardBinding(c.InstanceId, widgets[i].IsSelectedForDiscard)).ToArray()
                    : null);
        }

        private static bool IsPlayerGlassPhase(NativeActionHandles handles) =>
            handles.ActiveMainGameStatePhase == 2 ||
            handles.ActiveMainGameStateClass?.Contains("SelectGlassPlayer", StringComparison.OrdinalIgnoreCase) == true;

        private static bool IsInteractiveMainGameState(NativeActionHandles handles)
        {
            if (handles.HandCardsDiscardMode ||
                handles.HandCardsWidgetPtr != 0 ||
                handles.DuelButtonCompPtr != 0 ||
                ResolveTargetedSkillRuleId(handles.ActiveSkillSelectGlassClass) != null ||
                handles.ActiveMainGameStatePhase is 1 or 2)
            {
                return true;
            }
            string? cls = handles.ActiveMainGameStateClass;
            if (string.IsNullOrWhiteSpace(cls)) return false;
            return cls.Contains("SelectTrickCard", StringComparison.OrdinalIgnoreCase) ||
                   cls.Contains("SelectGlassPlayer", StringComparison.OrdinalIgnoreCase) ||
                   cls.Contains("PlayDrinkToBoard", StringComparison.OrdinalIgnoreCase) ||
                   cls.Contains("SuggestChangeRules", StringComparison.OrdinalIgnoreCase) ||
                   cls.Contains("CoinFlip", StringComparison.OrdinalIgnoreCase);
        }

        /// <summary>
        /// Maps ONLY the 4 verified WaitSelectForSkill targeted glass abilities to their solver RuleId.
        /// Explicitly returns null for GA_SkillEffect_SelectGlassTwice (Double-Fist),
        /// GA_SkillEffect_SelectGlassTwice_Fam (Bell of Confusion), GA_SkillEffect_SkipSelectGlass,
        /// and GA_Fam_SelectGlass so they NEVER bypass SelectGlassPlayer solver routing.
        /// </summary>
        internal static string? ResolveTargetedSkillRuleId(string? activeSkillClass)
        {
            if (string.IsNullOrWhiteSpace(activeSkillClass)) return null;
            if (activeSkillClass.Contains("SelectGlass_CheckGlass", StringComparison.OrdinalIgnoreCase)) return "check";
            if (activeSkillClass.Contains("SelectGlass_MultiplyAlcohol", StringComparison.OrdinalIgnoreCase)) return "demons_blessing";
            if (activeSkillClass.Contains("SelectGlass_RemoveGlass", StringComparison.OrdinalIgnoreCase)) return "breakthrough";
            if (activeSkillClass.Contains("SelectGlass_ChangeDrink", StringComparison.OrdinalIgnoreCase)) return "heaven_or_hell";
            return null;
        }

        internal static int? PickSkillTargetGlassSlot(LiveSnapshot snap, NativeActionHandles handles, string? resolvedRuleId = null, bool coinAim = false)
        {
            if (handles.CupSlotActorPtrs == null || handles.CupSlotActorPtrs.Count == 0) return null;
            string? ruleId = resolvedRuleId ?? ResolveTargetedSkillRuleId(handles.ActiveSkillSelectGlassClass);
            if (string.IsNullOrEmpty(ruleId)) return null;

            HashSet<int>? reg = handles.RegisteredCupSlots is { Count: > 0 }
                ? new HashSet<int>(handles.RegisteredCupSlots)
                : null;
            var candidates = snap.CupPosteriors
                .Where(c => !c.Consumed && handles.CupSlotActorPtrs.ContainsKey(c.SlotIndex) && (reg == null || reg.Contains(c.SlotIndex)))
                .ToList();
            if (candidates.Count == 0)
            {
                if (reg != null)
                {
                    foreach (int slot in reg)
                    {
                        if (handles.CupSlotActorPtrs.ContainsKey(slot)) return slot;
                    }
                }
                return null;
            }

            var candidateSlots = candidates.Select(c => c.SlotIndex).ToList();
            var candidateSlotSet = new HashSet<int>(candidateSlots);

            // 1. Solver-First: if live SolverTopK already has a targeted action for this exact ruleId on a legal slot, honor it.
            if (snap.SolverTopK != null)
            {
                foreach (SolverAdviceItem adv in snap.SolverTopK)
                {
                    if (!adv.ActionId.StartsWith("trick:", StringComparison.OrdinalIgnoreCase)) continue;
                    ParseTrickAction(adv.ActionId, out string advRule, out _, out int? advSlot);
                    if (advSlot.HasValue &&
                        string.Equals(advRule, ruleId, StringComparison.OrdinalIgnoreCase) &&
                        candidateSlotSet.Contains(advSlot.Value))
                    {
                        return advSlot.Value;
                    }
                }
            }

            // 2. Full Expectiminimax Evaluation for the active skill (works even after the card was already removed from hand!):
            // Correctly handles Check (Unknown > Deduced), Demon's Blessing (Water self-heal vs Femme poison trap),
            // Breakthrough (smash Water to trap Femme vs smash lethal cup), Heaven or Hell (never overwrite needed Water or poison trap),
            // and all active EndingPlan objectives (WinOverkill / LoseHeavyBust / WinWithPukeyKiss).
            if (snap.RemainingPool != null && snap.RemainingPool.Count > 0)
            {
                var cups = new List<CupSlot>(snap.CupPosteriors.Count);
                foreach (CupPosterior cp in snap.CupPosteriors)
                {
                    int cupMult = snap.CupMultipliers != null && snap.CupMultipliers.TryGetValue(cp.SlotIndex, out int m)
                        ? Math.Max(1, m)
                        : 1;
                    CupSlot slot = new(
                        SlotIndex: cp.SlotIndex,
                        Consumed: cp.Consumed,
                        PublicKnownBaseProof: cp.Consumed ? cp.KnownBaseProof : null,
                        CupProofOffset: 0,
                        PrivateKnowledge: null,
                        CupProofMultiplier: cupMult);
                    if (!cp.Consumed && cp.KnowledgeSource == CupKnowledgeSource.Revealed && cp.KnownBaseProof.HasValue)
                    {
                        slot = slot.WithPrivateKnowledge(Seat.Player, cp.KnownBaseProof.Value, snap.CupOrderEpoch);
                    }
                    cups.Add(slot);
                }

                var evalState = snap.SolverTable ?? new TableState(
                    RoundIndex: snap.Round,
                    TurnIndex: snap.Turn,
                    CupOrderEpoch: snap.CupOrderEpoch,
                    Phase: TurnPhase.TrickAndDrink,
                    CurrentActor: Seat.Player,
                    Player: new SeatState(
                        Seat.Player,
                        snap.PlayerDrunk,
                        snap.PlayerCap,
                        snap.PlayerCoins,
                        snap.PlayerTricks,
                        DrinkDeltaModifier: snap.PlayerBadBuzzAddition - snap.PlayerLiverReduction,
                        RedirectGainToOpponentThisTurn: snap.PlayerRedirectGainToOpponent,
                        HalvePositiveGainThisTurn: snap.PlayerHalvePositiveGain,
                        DemonsLiverReduction: snap.PlayerLiverReduction,
                        BadBuzzAddition: snap.PlayerBadBuzzAddition),
                    Femme: new SeatState(Seat.Femme, snap.FemmeDrunk, snap.FemmeCap, -1),
                    ActiveRule: snap.ActiveRule,
                    RemainingPool: snap.RemainingPool,
                    Cups: cups,
                    ComboRules: snap.ComboRules,
                    PlayerActedThisTray: snap.PlayerActedThisTray,
                    FemmeActedThisTray: snap.FemmeActedThisTray,
                    IsReverseGlassSelect: snap.IsReverseGlassSelect,
                    PendingOpponentForcedDrinks: snap.PendingOpponentForcedDrinks,
                    OverkillMargin: snap.OverkillMargin,
                    PlayerHandLimit: snap.PlayerHandLimit);

                SolveBudget budget = snap.EndingPlan is { IsActive: true } ep
                    ? SkillTargetSolveBudget with { Objective = ep.Objective, ActiveEndingPlan = ep }
                    : SkillTargetSolveBudget;
                ActionEvaluation? best = SkillTargetSolver.PickBestTargetCupForActiveSkill(
                    evalState,
                    ruleId,
                    candidateSlots,
                    coinAim ? RuleConfig.NativeAutopilot : RuleConfig.Default,
                    budget);
                if (best?.Action.TargetCupIndex is int solvedSlot && candidateSlotSet.Contains(solvedSlot))
                {
                    return solvedSlot;
                }
            }

            // 3. Minimal fallback only when RemainingPool is absent (synthetic snapshots without pool):
            if (string.Equals(ruleId, "check", StringComparison.OrdinalIgnoreCase))
            {
                CupPosterior? unknown = candidates.FirstOrDefault(c => c.KnowledgeSource == CupKnowledgeSource.Unknown);
                if (unknown != null) return unknown.SlotIndex;
                CupPosterior? unopened = candidates.FirstOrDefault(c => c.KnowledgeSource != CupKnowledgeSource.Revealed);
                return (unopened ?? candidates[0]).SlotIndex;
            }
            if (string.Equals(ruleId, "breakthrough", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(ruleId, "demons_blessing", StringComparison.OrdinalIgnoreCase))
            {
                return candidates
                    .OrderByDescending(c => c.BustProbIfSelfDrinks)
                    .ThenByDescending(c => c.ExpectedEffectiveProof)
                    .First().SlotIndex;
            }
            // heaven_or_hell without pool: prefer an Unknown or non-beneficial cup rather than blindly overwriting Water
            return candidates
                .OrderByDescending(c => c.KnowledgeSource == CupKnowledgeSource.Unknown ? 1 : 0)
                .ThenByDescending(c => c.ExpectedEffectiveProof)
                .First().SlotIndex;
        }

        internal static ulong ResolveHandCardWidgetClickPtr(
            IReadOnlyList<HandCardWidgetHandle>? widgets,
            string ruleId,
            int? skillItemId)
        {
            if (widgets == null || widgets.Count == 0) return 0;

            if (string.Equals(ruleId, "facedown_hidden", StringComparison.OrdinalIgnoreCase))
            {
                HandCardWidgetHandle? fd = widgets.FirstOrDefault(w => w.CanSelect && w.IsFaceDown && w.ClickTargetPtr != 0);
                if (fd != null) return fd.ClickTargetPtr;
            }

            if (skillItemId.HasValue && skillItemId.Value > 0)
            {
                HandCardWidgetHandle? byId = widgets.FirstOrDefault(w => w.CanSelect && !w.IsFaceDown && w.SkillItemId == skillItemId.Value && w.ClickTargetPtr != 0);
                if (byId != null) return byId.ClickTargetPtr;
            }

            if (!string.IsNullOrWhiteSpace(ruleId))
            {
                HandCardWidgetHandle? byRule = widgets.FirstOrDefault(w => w.CanSelect && !w.IsFaceDown && string.Equals(w.RuleId, ruleId, StringComparison.OrdinalIgnoreCase) && w.ClickTargetPtr != 0);
                if (byRule != null) return byRule.ClickTargetPtr;
            }

            return 0;
        }

        internal static ulong ResolveSkillCardActorPtr(
            IReadOnlyList<SkillCardActorHandle>? actors,
            string ruleId,
            int? skillItemId)
        {
            if (actors == null || actors.Count == 0) return 0;

            if (string.Equals(ruleId, "facedown_hidden", StringComparison.OrdinalIgnoreCase))
            {
                SkillCardActorHandle? fd = actors.FirstOrDefault(a => a.IsFaceDown && a.ActorPtr != 0);
                if (fd != null) return fd.ActorPtr;
            }

            if (skillItemId.HasValue && skillItemId.Value > 0)
            {
                SkillCardActorHandle? byId = actors.FirstOrDefault(a => !a.IsFaceDown && a.SkillItemId == skillItemId.Value && a.ActorPtr != 0);
                if (byId != null) return byId.ActorPtr;
            }

            if (!string.IsNullOrWhiteSpace(ruleId))
            {
                SkillCardActorHandle? byRule = actors.FirstOrDefault(a => !a.IsFaceDown && string.Equals(a.RuleId, ruleId, StringComparison.OrdinalIgnoreCase) && a.ActorPtr != 0);
                if (byRule != null) return byRule.ActorPtr;
            }

            return 0;
        }

        private static string FormatCupPos(int slotIndex, IReadOnlyDictionary<int, string>? slotLabels)
        {
            if (slotLabels != null && slotLabels.TryGetValue(slotIndex, out string? name) && !string.IsNullOrWhiteSpace(name))
            {
                return name;
            }
            return slotIndex switch { 0 => "左杯", 1 => "中杯", 2 => "右杯", _ => $"第{slotIndex + 1}杯" };
        }

        private static string ResolveActionLabel(NativeDecisionContext ctx, string actionId)
        {
            return ctx.LegalActions.FirstOrDefault(a => string.Equals(a.ActionId, actionId, StringComparison.OrdinalIgnoreCase))?.LabelZh ?? actionId;
        }

        private static string BuildProgressSignature(LiveSnapshot snap)
        {
            string uf = snap.UiFocus == null
                ? "no_uf"
                : $"{snap.UiFocus.SelectedCupSlot?.ToString() ?? "_"}:{snap.UiFocus.ActiveSubWidgetClass ?? snap.UiFocus.ActiveWidgetClass ?? "_"}:{snap.UiFocus.HandChoiceSide ?? "_"}:{snap.UiFocus.FocusedChoiceIndex?.ToString() ?? "_"}:{(snap.UiFocus.DialogueVisible ? 1 : 0)}:{(snap.UiFocus.DialogueWaitingForNext ? 1 : 0)}:{snap.UiFocus.DialogueRequestId}";
            NativeActionHandles? h = snap.NativeHandles;
            ulong discardSelMask = 0;
            if (h?.HandCardWidgets != null)
            {
                for (int i = 0; i < h.HandCardWidgets.Count && i < 63; i++)
                {
                    if (h.HandCardWidgets[i].IsSelectedForDiscard) discardSelMask |= 1UL << i;
                }
            }
            string gs = h == null
                ? "no_gs"
                : $"{h.ActiveMainGameStateClass ?? "_"}:{h.ActiveMainGameStatePhase}:{h.ActiveSkillSelectGlassClass ?? "_"}:{(h.HandCardsWidgetPtr != 0 ? 1 : 0)}:{(h.HandCardsDiscardMode ? 1 : 0)}:{h.DiscardSelectedCount}/{h.DiscardRequiredCount}:{(h.DiscardCanConfirm ? 1 : 0)}:{discardSelMask:X}:{(h.DuelButtonCompPtr != 0 ? 1 : 0)}:{h.RegisteredCupSlots?.Count ?? -1}";
            return $"{snap.Phase}|{snap.Round}|{snap.Turn}|{snap.CupOrderEpoch}|{snap.PlayerDrunk}|{snap.PlayerCoins}|{snap.PlayerTricks.Count}|{snap.CupPosteriors.Count(c => !c.Consumed)}|{snap.Exploration?.RemainingSearchCount ?? -1}|{snap.Exploration?.ActiveSoulChoice?.SoulKey ?? ""}|{uf}|{gs}";
        }

        private SupervisorTickOutput BuildTickOutput(AutopilotStatusId prevStatus, bool highPriority, string? executedSummary = null)
        {
            return new SupervisorTickOutput(
                Status: _status,
                DetailZh: _detailZh,
                StatusChanged: _status != prevStatus,
                HighPriorityAlert: highPriority,
                ExecutedKeySummary: executedSummary);
        }

        private RescueCommandResult FailRescue(string action, string reasonZh, int maxSteps)
        {
            return new RescueCommandResult(false, action, _activeRescueToken, _status.ToProtocolId(),
                reasonZh, _rescueStepsUsed, maxSteps, false, false);
        }

        private void ClearPendingDecision()
        {
            _pendingDecision = null;
            _approvedDecisionKey = null;
            _approvedActionId = null;
        }

        private void ClearVisualRescue()
        {
            _activeRescueToken = null;
            _rescueStalledSig = string.Empty;
            _rescueStepsUsed = 0;
        }

        private void ResetStallTracker()
        {
            _activeActionKey = string.Empty;
            _activeActionProgressSig = string.Empty;
            _activeActionSinceUtc = DateTime.MinValue;
            _l1RetryCount = 0;
        }
    }
}
