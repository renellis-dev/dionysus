using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.WebSockets;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Threading;
using System.Threading.Channels;
using System.Threading.Tasks;
using Dgr.Solver.Catalog;
using Dgr.Solver.Engine;
using Dgr.Solver.Model;
using Dgr.Solver.Planning;
using Dgr.Solver.Rules;
using Dgr.Ue5Probe.Actuator;

namespace Dgr.Ue5Probe
{
    public sealed record DiscoveryInfo(int V, int Port, string Token)
    {
        public string? FarmId { get; init; }
        public string? Slot { get; init; }
        public bool WatchOnly { get; init; }
    }

    /// <summary>
    /// Loopback WebSocket client (ws://127.0.0.1:PORT/bridge) matching PROTOCOL.md v1.
    /// Streams fog-of-war-safe UE 5.8 state snapshots (with exact Ghidra-verified card levels, effects,
    /// TrickTax costs, passive modifiers, and Top-3 Expectiminimax advice) into cortico-world-dgr.
    /// </summary>
    public sealed class BridgeSession : IDisposable
    {
        private static readonly JsonSerializerOptions JsonOpts = new()
        {
            PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
            PropertyNameCaseInsensitive = true,
            Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
            DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
        };

        private readonly string _discoveryPath;
        private readonly Ue5MemoryReader _reader;
        private readonly int _intervalMs;
        private readonly bool _cliForceSearchRadar;
        private readonly string? _cliTargetEnding;
        private readonly RulePluginRegistry _registry = RulePluginRegistry.CreateDefault();
        private readonly IInputDriver _inputDriver;
        private readonly IHumanOverrideMonitor _overrideMonitor;
        private readonly IGameWindowCapturer _capturer;
        private readonly IAutopilotSupervisor _supervisor;
        private readonly bool _inProcessNativeMode;
        private readonly Action<string>? _logCallback;
        private readonly SemaphoreSlim _sendLock = new(1, 1);
        private readonly object _supervisorLock = new();
        private readonly INativeStage? _stage;
        private readonly Func<bool, bool>? _hostLease;
        private readonly Action? _enterWatch;
        private sealed record Frame(LiveSnapshot Snap, SupervisorTickOutput TickOut, string? RescueToken, int ViewEpoch);
        internal sealed record WalkNotice(long Seq, long SampleMs, RoomWalk? Walk)
        {
            internal object Payload() => new {
                type="event", kind="room_walk", active=Walk != null, seq=Seq, sampleMs=SampleMs,
                gameLevel=Walk?.GameLevel, round=Walk?.Round, spot=Walk?.Spot, phase=Walk?.Phase,
                pose=Walk?.Motion.Pose, door=Walk?.Motion.Door, menuClosed=Walk != null
            };
        }
        // Game-thread samples never renew a lease. An explicit stop supersedes
        // queued positions. If native sampling stops (e.g. F8), expire the
        // last position even without a subsequent game-thread callback.
        internal sealed class RoomWalkFeed
        {
            private long _seq, _last;
            private bool _active;
            internal bool Due(long now) { lock (this) return _active && now - _last >= 95; }
            internal bool Current(WalkNotice item) { lock (this) return item.Walk == null || item.Seq == _seq; }
            internal int? Expiry(long now)
            {
                lock (this) return _active ? (int)Math.Clamp(220 - (now - _last), 1, 220) : null;
            }
            internal WalkNotice? Next(RoomWalk? walk, long now, long sampleMs, bool ifExpired=false)
            {
                lock (this)
                {
                    if (ifExpired && (!_active || now - _last < 220)) return null;
                    if (walk == null ? !_active : _active && now - _last < 95) return null;
                    _active = walk != null;
                    _last = now;
                    return new(++_seq, sampleMs, walk);
                }
            }
        }
        private sealed record SeatRequest(LiveSnapshot Snap, string Token, int SeatEpoch);
        // Only ordinary telemetry may be skipped. Never evict a decision or receipt to make room for a frame.
        private sealed class Link
        {
            internal readonly Channel<object> Queue = Channel.CreateBounded<object>(64);
            internal readonly RoomWalkFeed Walking = new();
            internal void SetWalk(RoomWalk? walk, long sampleMs)
            {
                if (Walking.Next(walk, Environment.TickCount64, sampleMs) is { } item) Post(item);
            }

            internal async ValueTask<object> TakeAsync(CancellationToken token)
            {
                while (Walking.Expiry(Environment.TickCount64) is int ms)
                {
                    using var wait = CancellationTokenSource.CreateLinkedTokenSource(token);
                    wait.CancelAfter(ms);
                    try { return await Queue.Reader.ReadAsync(wait.Token); }
                    catch (OperationCanceledException) when (!token.IsCancellationRequested)
                    {
                        if (Walking.Next(null, Environment.TickCount64, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                            ifExpired:true) is { } stop) return stop;
                    }
                }
                return await Queue.Reader.ReadAsync(token);
            }
            internal readonly FemmeSeat? Seat;
            internal volatile bool MenuProbe;
            internal bool WatchSampled, WatchReadFailed;
            internal int MenuSeq;
            internal long MenuLast;
            internal readonly SubtitleScheduler? Subtitles;
            internal bool ReleaseSeat;
            internal int SeatEpoch, ViewEpoch;
            internal Link(INativeStage? stage)
            {
                if (stage == null) return;
                Seat = new(stage, Post, (snap, token) => Post(new SeatRequest(snap, token, SeatEpoch)));
                Subtitles = new(stage, Post);
            }
            internal void Post(object message)
            {
                if (message is Frame { TickOut.ExecutedKeySummary: null, TickOut.NewDecisionRequest: null, TickOut.NewVisualRescue: null, TickOut.TableResult: null,
                    Snap.PlayerBusted: false, Snap.FemmeBusted: false } && Queue.Reader.Count >= 2) return;
                if (!Queue.Writer.TryWrite(message))
                    Queue.Writer.TryComplete(new IOException("Bridge consumer stalled"));
            }
        }
        private volatile Link? _link;
        private Link? _gameThreadLink;
        private readonly object _pendingRescueWorkLock = new();
        private (Func<LiveSnapshot, RescueCommandResult> Work, TaskCompletionSource<RescueCommandResult> Tcs)? _pendingGameThreadRescue;

        // One lifecycle per game process, independent of websocket reconnects.
        private readonly RunCompletion _completion = new();
        internal sealed class RunCompletion
        {
            private bool _won, _title, _lostRound;
            private (int Level, int Round) _play;
            private int _level, _round;
            private ulong _battleInstance, _doorInstance;
            private (string Asset, ulong Instance)? _terminalOwner;
            internal NestedStory Nested { get; private set; }
            internal int Ending { get; private set; }
            internal int CurrentEnding { get; private set; }

            private void ResetSettlement()
            {
                _won = _lostRound = false;
                _level = _round = 0;
                _battleInstance = _doorInstance = 0;
                _terminalOwner = null;
            }

            // EndingIDsReachedThisRun can contain other, non-terminal awards.
            // Keep duplicate terminal entries ambiguous even if the IDs agree.
            private static int TerminalId(int[] ids)
            {
                int result = 0;
                foreach (int id in ids)
                {
                    if (id is < 1 or > 10) return -1;
                    if (id is not (1 or 5 or 9 or 10)) continue;
                    if (result != 0) return -1;
                    result = id;
                }
                return result;
            }

            // END10 #53 and END05 #19 wait before AchieveEnding. Require
            // independent award evidence as well as the current presentation.
            private static bool TerminalStep(int id, StoryCommand cmd, ulong nextOwner) => cmd.Command switch
            {
                "BCS_ChobiCommand_ShowEnding" or "BCS_ChobiCommand_HideEnding" => true,
                "BCS_ChobiCommand_WaitNext" => nextOwner == cmd.Ptr,
                "BCS_ChobiCommand_ShowGrowthScreen" => id is 1 or 5 or 9,
                "BCS_ChobiCommand_ShowGrowthScreenLeftOnly" => id == 10,
                _ => false
            };

            // Nested RunScript commands can be live under the original CBS
            // instance. Anchor the instance to this actual victory/defeat.
            // Ambiguous owners and a different invocation get no authority.
            private NestedStory IdentifyNested(LiveSnapshot snap, StoryCommand cmd, int award)
            {
                if (cmd.Asset == "CS_Search_DoorToBar" && _lostRound && !_won &&
                    award is 0 or 5 && !snap.InMatch && snap.Exploration?.IsWinSearch != true)
                {
                    if (_doorInstance == 0 && award == 0 &&
                        snap.Exploration is { IsWinSearch:false, IsChallengeMode:false } &&
                        snap.NativeHandles is { SearchPlayerPossessed:true }) _doorInstance = cmd.Instance;
                    if (_doorInstance == cmd.Instance && cmd.Command is "BCS_ChobiCommand_WaitNext" or
                        "BCS_ChobiCommand_ShowEnding" or "BCS_ChobiCommand_HideEnding" or
                        "BCS_ChobiCommand_ShowGrowthScreen" or "BCS_ChobiCommand_Dialogue")
                        return NestedStory.Trip;
                }
                if (cmd.Asset != "CS_Battle_Win" || _lostRound || snap.PlayerBusted ||
                    _battleInstance != cmd.Instance) return NestedStory.None;
                if (_level <= 3 && award == 0 && cmd.Command == "BCS_ChobiCommand_WaitPickKeyItems")
                    return NestedStory.Reward;
                if (!_won || award is not (0 or 9 or 10)) return NestedStory.None;
                if (award == 0 && Ending == 0 && cmd.Command is "BCS_ChobiCommand_WaitSelectGlass" or "BCS_ChobiCommand_WaitChoice")
                    return NestedStory.Final;
                if (cmd.Command is "BCS_ChobiCommand_WaitNext" or "BCS_ChobiCommand_ShowEnding" or "BCS_ChobiCommand_HideEnding" or
                    "BCS_ChobiCommand_ShowGrowthScreen" or "BCS_ChobiCommand_ShowGrowthScreenLeftOnly" or
                    "BCS_ChobiCommand_Dialogue" or "BCS_ChobiCommand_DialogueNoVoice")
                    return NestedStory.Final;
                return NestedStory.None;
            }

            internal object? Observe(LiveSnapshot snap)
            {
                Nested = NestedStory.None;
                CurrentEnding = 0;
                if (!snap.ProcessFound) return null;
                if (snap.UiFocus?.ActiveWidgetClass == "WB_Title_C")
                {
                    _play = default;
                    if (Ending == 0) ResetSettlement();
                    if (Ending == 0 || _title || snap.InMatch) return null;
                    _title = true;
                    return new { type = "event", kind = "run_returned_to_title", highPriority = true,
                        endingId = Ending, round = _round, summaryZh = "结局后已回到标题画面" };
                }
                if (snap.GameLevel is < 1 or > 4 || snap.Round <= 0) return null;
                var hand = (snap.GameLevel, snap.Round);
                bool challenge = snap.Story?.Challenge == true || snap.Progress?.Challenge == true ||
                    snap.Exploration?.IsChallengeMode == true;
                if (snap.InMatch && snap.Phase is "bottle_rack_setup" or "trick_and_drink" &&
                    !snap.PlayerBusted && !snap.FemmeBusted && snap.Story?.IsFinal != true &&
                    snap.Story?.InStory != true && snap.Story?.Has("CS_Battle_GameOver") != true &&
                    snap.Story?.Has("CS_Battle_Win") != true && snap.Story?.Has("CS_Search_DoorToBar") != true)
                {
                    // Story is not sampled on ordinary chapter 1/2 turns.
                    _play = challenge ? default : hand;
                    ResetSettlement();
                    _title = false;
                    Ending = 0;
                    return null;
                }
                if (_title || challenge || snap.Story is not { } story) return null;
                if (hand != _play) _play = default;
                if (_level != 0 && hand != (_level, _round))
                {
                    if (Ending != 0) return null;
                    ResetSettlement();
                }

                int award = TerminalId(story.RunEndings);
                if (Ending == 0 && award == 0 && snap.InMatch && snap.Phase == "round_settling")
                {
                    if (snap.PlayerBusted && !snap.FemmeBusted && _play == hand && !_won)
                    {
                        _lostRound = true;
                        (_level, _round) = hand;
                    }
                    if (!_lostRound && snap.FemmeBusted && !snap.PlayerBusted)
                    {
                        (_level, _round) = hand;
                        // A late attachment on a growth page can still show
                        // the old bust. Only play or its live victory script
                        // can independently establish a pending final.
                        bool victory = snap.NativeHandles?.ActiveMainGameStateClass == "GA_MainGameState_BustBartender_C" &&
                            story.Scripts is [{Asset:"CS_Battle_Win" or "CS_EVENT_230_00", Instance:>0, Ptr:>0,
                                Command:not ("" or "?" or "BCS_ChobiCommand_ShowEnding" or "BCS_ChobiCommand_HideEnding"
                                    or "BCS_ChobiCommand_ShowGrowthScreen" or "BCS_ChobiCommand_ShowGrowthScreenLeftOnly")}];
                        if (_level == 4 && story.Wins >= 2 && (_play == hand || victory)) _won = true;
                        if (_battleInstance == 0 && victory && story.Scripts[0].Asset == "CS_Battle_Win")
                            _battleInstance = story.Scripts[0].Instance;
                    }
                }
                if (_level == 0 || award < 0 || (_lostRound ? snap.FemmeBusted : snap.PlayerBusted) ||
                    story.Scripts is not [{ Ptr: > 0, Instance: > 0 } cmd]) return null;
                var owner = (cmd.Asset, cmd.Instance);
                if (_terminalOwner is { } bound && owner != bound) return null;
                Nested = IdentifyNested(snap, cmd, award);
                if (Ending != 0)
                {
                    // Saving can clear the run list before the growth page.
                    // A recorded outcome cannot grant another script a title click.
                    if ((award == 0 || award == Ending) && TerminalStep(Ending, cmd, story.NextOwner))
                        CurrentEnding = Ending;
                    return null;
                }

                // A single, live direct owner must agree with the same award
                // as a nested command. Match losses and the bathroom alone
                // cannot end a run. Other achievements are not terminal here.
                int end = cmd.Asset switch
                {
                    "CS_Battle_GameOver" when _lostRound => 1,
                    "CS_EVENT_END05_00" when _lostRound => 5,
                    "CS_EVENT_END09_00" when _won => 9,
                    "CS_EVENT_END10_00" when _won => 10,
                    "CS_Search_DoorToBar" when Nested == NestedStory.Trip => 5,
                    "CS_Battle_Win" when Nested == NestedStory.Final && award is 9 or 10 => award,
                    _ => 0
                };
                if (end == 0) return null;
                if (award == 0 && Nested == NestedStory.None) _terminalOwner = owner;
                if (award != end || !TerminalStep(end, cmd, story.NextOwner)) return null;

                _terminalOwner = owner;
                CurrentEnding = Ending = end;
                if (_lostRound)
                    return new { type = "event", kind = "run_lost", highPriority = true,
                        gameLevel = _level, round = _round, endingId = end, script = cmd.Asset,
                        evidence = "ending_this_run", reason = end == 1 ? "game_over" : "trip",
                        summaryZh = end == 1 ? "整趟结束，游戏结束结局" : "整趟结束，跌落结局" };
                return new { type = "event", kind = "run_cleared", highPriority = true, gameLevel = _level,
                    round = _round, endingId = end, script = cmd.Asset,
                    evidence = story.GrowthEnding == end ? "growth" : "ending_this_run",
                    summaryZh = $"第四章通关 END{end:00}，整趟结束" };
            }
        }

        private int _seq;
        private LiveSnapshot? _prev;
        private volatile bool _wsConnected;
        // Only the initial Waiting state may acquire a native input lease.
        // After any gap, WatchWaiting can only accept a read-only welcome.
        private enum NativeMode { Waiting, WatchWaiting, Watch, Autopilot }
        private volatile NativeMode _nativeMode;
        private static readonly SupervisorTickOutput WatchOutput =
            new(AutopilotStatusId.Idle, "只观察，不会操作游戏", false, false);
        private long _nextReadFailureMs;
        private volatile bool _pendingGameThreadTimeReset;
        private DateTime _lastGameThreadSampleUtc = DateTime.MinValue;
        private string _lastStateHash = string.Empty;
        private string _lastAdviceKey = string.Empty;
        private string _pendingAdviceKey = string.Empty;
        private DateTime _pendingAdviceSinceUtc = DateTime.MinValue;
        private DateTime _lastStateSentUtc = DateTime.MinValue;
        private int _consecutiveRescueCaptureFails;
        private bool _disposed;

        public BridgeSession(
            string discoveryPath,
            Ue5MemoryReader reader,
            int intervalMs,
            bool cliForceSearchRadar = false,
            string? cliTargetEnding = null,
            IInputDriver? inputDriver = null,
            IHumanOverrideMonitor? overrideMonitor = null,
            IGameWindowCapturer? capturer = null,
            IAutopilotSupervisor? supervisor = null,
            bool inProcessNativeMode = false,
            Action<string>? logCallback = null,
            INativeStage? stage = null,
            Func<bool, bool>? hostLease = null,
            Action? enterWatch = null)
        {
            _discoveryPath = discoveryPath;
            _reader = reader;
            _intervalMs = Math.Clamp(intervalMs, inProcessNativeMode ? 33 : 100, 5000);
            _cliForceSearchRadar = cliForceSearchRadar;
            _cliTargetEnding = !string.IsNullOrWhiteSpace(cliTargetEnding)
                ? EndingRoutePlanner.NormalizeTargetEnding(cliTargetEnding)
                : null;
            _inProcessNativeMode = inProcessNativeMode;
            _stage = null; // F1/F1b never instantiate a seat or subtitle scheduler.
            _hostLease = hostLease;
            _enterWatch = enterWatch;
            _logCallback = logCallback;
            _inputDriver = inputDriver ?? new Win32InputDriver();
            _overrideMonitor = overrideMonitor ?? new Win32HumanOverrideMonitor();
            _capturer = capturer ?? new GameWindowCapturer(_inputDriver);
            _supervisor = supervisor ?? new DiscreteActuatorSupervisor(_inputDriver);

            if (!_inProcessNativeMode)
            {
                _overrideMonitor.HumanTakeoverDetected += reason =>
                {
                    lock (_supervisorLock)
                    {
                        _supervisor.NotifyHumanTakeover(reason);
                        _overrideMonitor.Armed = false;
                    }
                };
                _overrideMonitor.EmergencyStopToggled += () =>
                {
                    lock (_supervisorLock)
                    {
                        AutopilotStatusId st = _supervisor.ToggleEmergencyStop();
                        _overrideMonitor.Armed = st == AutopilotStatusId.Running && _supervisor.Config.AllowAutopilotInput && _supervisor.Config.IsAutopilotMode;
                    }
                };
            }
        }

        private void SampleWatch(Link link, int dirtyFlags)
        {
            DateTime now = DateTime.UtcNow;
            if (link.WatchSampled && dirtyFlags == 0 && (now - _lastGameThreadSampleUtc).TotalMilliseconds < _intervalMs) return;
            _lastGameThreadSampleUtc = now;
            _reader.FemmeView = false;
            _reader.TableH3 = false;
            _reader.NativeRoomWalk = false;
            _reader.NativeCoinAim = false;
            _reader.NativeBattleSkip = false;
            LiveSnapshot? snap = null;
            try { snap = _reader.TryReadWatchSnapshot(!link.WatchSampled); }
            finally
            {
                link.WatchSampled = true;
                if (snap == null && !link.WatchReadFailed)
                {
                    link.WatchReadFailed = true;
                    link.Post(new { type = "event", kind = "read_failed", summaryZh = "暂时无法读数", highPriority = true });
                }
            }
            if (snap == null) return;
            link.WatchReadFailed = false;
            link.Post(new Frame(snap, WatchOutput, null, link.ViewEpoch));
        }

        /// <summary>
        /// Called strictly on UE 5.8 GameThread (inside UGameViewportClient::Tick) in Scheme A in-process mode.
        /// Samples memory &amp; executes at most 1 native action on GameThread, then hands off to background WS thread lock-free.
        /// </summary>
        public void OnGameThreadTick(int dirtyFlags = 0)
        {
            if (!_inProcessNativeMode) return;
            if (_nativeMode != NativeMode.Autopilot) _reader.ResetLedger.Clear();
            // Before welcome, during watch, and after watch disconnect, never
            // reach resets, seat/subtitle, rescue work or either supervisor tick.
            switch (_nativeMode)
            {
                case NativeMode.Waiting:
                    if (!_disposed && !_wsConnected && _link is { MenuProbe:true } menu &&
                        Environment.TickCount64 - menu.MenuLast >= 250)
                    {
                        menu.MenuLast = Environment.TickCount64;
                        var sample = _reader.ReadStartMenu(++menu.MenuSeq);
                        if (sample != null && menu == _link && !_wsConnected &&
                            _nativeMode == NativeMode.Waiting) menu.Post(sample);
                    }
                    return;
                case NativeMode.Watch:
                    if (_wsConnected && !_disposed && _link is { } watch) SampleWatch(watch, dirtyFlags);
                    return;
                case NativeMode.WatchWaiting:
                    return;
                case NativeMode.Autopilot:
                    break;
                default:
                    return;
            }
            Link? link;
            AutopilotRuntimeConfig config;
            int viewEpoch;
            lock (_supervisorLock)
            {
                if (_nativeMode != NativeMode.Autopilot) return;
                link = _wsConnected && !_disposed ? _link : null;
                if (_gameThreadLink != link)
                {
                    _reader.ResetLedger.Clear();
                    _gameThreadLink?.Seat?.Reset();
                    _gameThreadLink?.Subtitles?.Reset();
                    _reader.FemmeView = false;
                    _gameThreadLink = link;
                }
                if (_pendingGameThreadTimeReset)
                {
                    _pendingGameThreadTimeReset = false;
                    (_supervisor as InProcessNativeSupervisor)?.ResetTimeDilationImmediate();
                }
                if (link == null) return;
                config = _supervisor.Config;
                viewEpoch = link.ViewEpoch;
                if (link.ReleaseSeat) link.Seat?.Tick(null, config, Environment.TickCount64);
                link.Subtitles?.FlushRevocation();
                link.ReleaseSeat = false;
            }

            DateTime now = DateTime.UtcNow;
            // Bound the quiet-frame delay before noticing a new QTE while accelerated.
            // Keep wall-clock cooldowns, dirty frames and the separate watch sampler unchanged.
            double sampleMs = _supervisor is InProcessNativeSupervisor speed && speed.AppliedTimeDilation > 1
                ? Math.Max(16, _intervalMs / speed.AppliedTimeDilation) : _intervalMs;
            if (dirtyFlags == 0 && (now - _lastGameThreadSampleUtc).TotalMilliseconds < sampleMs &&
                !(config.EnableRoomWalk && link.Walking.Due(Environment.TickCount64)))
            {
                return;
            }
            _lastGameThreadSampleUtc = now;

            _reader.FemmeView = config.IsFemmeView;
            _reader.TableH3 = config.TableH3;
            _reader.NativeRoomWalk = config.EnableRoomWalk && _hostLease != null &&
                _supervisor is InProcessNativeSupervisor { NeedsRoomPose:true };
            bool playing = _inProcessNativeMode && config.IsSolverAutopilotMode &&
                config.AllowAutopilotInput && !config.AutopilotPaused;
            if (!playing || !config.TableH3 || config.IsFemmeView) _reader.ResetLedger.Clear();
            _reader.NativeCoinAim = playing && config.CoinAim;
            _reader.NativeBattleSkip = playing && config.EnableBattleSkip &&
                config.TableH3 && _hostLease != null;
            LiveSnapshot? snap;
            try { snap = _reader.TryReadAutopilotSnapshot(); }
            catch (Exception ex)
            {
                _reader.ResetLedger.Clear();
                // Same fail-closed lease revocation as the outer native callback.
                _hostLease?.Invoke(false);
                ReportReadFailure(link, ex);
                return;
            }
            lock (_supervisorLock)
            {
                if (!_wsConnected || link != _link || config != _supervisor.Config || link.ReleaseSeat || viewEpoch != link.ViewEpoch) return;
                var clock = Environment.TickCount64;
                link.Seat?.Tick(snap, config, clock);
                link.Subtitles?.Tick(snap, config.AllowModelSpeak, clock);
            }
            if (snap == null)
            {
                _reader.ResetLedger.Clear();
                ReportReadFailure(link);
                (_supervisor as InProcessNativeSupervisor)?.ResetTimeDilationImmediate();
                return;
            }

            // Execute any pending L2 rescue command strictly on GameThread before routine tick
            (Func<LiveSnapshot, RescueCommandResult> Work, TaskCompletionSource<RescueCommandResult> Tcs)? rescueJob = null;
            lock (_pendingRescueWorkLock)
            {
                rescueJob = _pendingGameThreadRescue;
                _pendingGameThreadRescue = null;
            }
            if (rescueJob.HasValue)
            {
                _reader.ResetLedger.Clear();
                try
                {
                    RescueCommandResult r;
                    lock (_supervisorLock)
                    {
                        if (!_wsConnected || link != _link || viewEpoch != link.ViewEpoch || _supervisor.Config.IsFemmeView ||
                            rescueJob.Value.Tcs.Task.IsCompleted)
                        {
                            rescueJob.Value.Tcs.TrySetCanceled();
                            return;
                        }
                        r = rescueJob.Value.Work(snap);
                    }
                    rescueJob.Value.Tcs.TrySetResult(r);
                }
                catch (Exception ex)
                {
                    rescueJob.Value.Tcs.TrySetException(ex);
                }
                return;
            }

            SupervisorTickOutput tickOut;
            string? activeRescueToken;
            lock (_supervisorLock)
            {
                if (!_wsConnected || link != _link || config != _supervisor.Config || viewEpoch != link.ViewEpoch) return;
                if (config.IsSolverAutopilotMode && !config.IsFemmeView)
                {
                    if (_completion.Observe(snap) is { } notice) link.Post(notice);
                    if ((_completion.CurrentEnding != 0 || _completion.Nested != NestedStory.None) && snap.Story is { } story)
                        snap = snap with { Story = story with { ClearedEnding = _completion.CurrentEnding, Nested = _completion.Nested } };
                }
                tickOut = _supervisor is InProcessNativeSupervisor nativeSup
                    ? nativeSup.TickWithDirtyFlags(snap, _reader.AttachedPid, dirtyFlags)
                    : _supervisor.Tick(snap, _reader.AttachedPid);
                // Bind on the game thread before the next read. A TableResult can
                // be superseded or refused and is not a receipt (F55 #672/#673).
                if (tickOut.Status != AutopilotStatusId.Running) _reader.ResetLedger.Clear();
                else if (playing && config.TableH3 && !config.IsFemmeView && tickOut.TableDispatch is { } dispatched)
                    _reader.ResetLedger.Dispatched(snap, dispatched, Environment.TickCount64);
                activeRescueToken = _supervisor.ActiveRescueToken;
                if (config.EnableRoomWalk || link.Walking.Expiry(Environment.TickCount64).HasValue)
                    link.SetWalk(_reader.NativeRoomWalk && playing && tickOut.Status == AutopilotStatusId.Running &&
                        snap.UiFocus is { IsGameMenuOpen:false, ActiveWidgetClass:null, ActiveSubWidgetClass:null }
                        ? tickOut.RoomWalk : null, new DateTimeOffset(now).ToUnixTimeMilliseconds());
            }
            if (!string.IsNullOrEmpty(tickOut.ExecutedKeySummary))
            {
                LogMessage($"[dgr-inprocess] act: {tickOut.ExecutedKeySummary} (phase={snap.Phase} r={snap.Round} t={snap.Turn} dirty=0x{dirtyFlags:X})");
            }

            link.Post(new Frame(snap, tickOut, activeRescueToken, viewEpoch));
        }

        // GameThread only. A successful read does not re-arm a burst of failures.
        private void ReportReadFailure(Link link, Exception? error = null)
        {
            link.SetWalk(null, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
            long now = Environment.TickCount64;
            if (now < _nextReadFailureMs) return;
            _nextReadFailureMs = now + 10_000;
            string step = _reader.ReadStage;
            string reason = error?.GetType().Name ?? "unavailable";
            LogMessage($"[F1b] read_failed step={step} reason={reason}");
            link.Post(new { type = "event", kind = "read_failed", highPriority = true,
                step, reason, summaryZh = $"读取失败 {step} ({reason})" });
        }

        private void LogMessage(string msg)
        {
            if (_logCallback != null)
            {
                _logCallback(msg);
            }
            else
            {
                Console.Error.WriteLine(msg);
            }
        }

        public static string NativeModVersion { get; } =
            $"{typeof(BridgeSession).Assembly.GetName().Version!.ToString(3)}-dionysus-f1b";
        // Legacy hosts and the farm pin their original protocol identifier
        // (also installed.json's mod). Only the pet opts into the new handshake.
        private static string HostModVersion(bool pet) =>
            !pet && NativeModVersion == "0.8.1-dionysus-f1b" ? "0.8.0-dionysus-f1b" : NativeModVersion;

        public static string DefaultDiscoveryPath()
        {
            // Use the same discovery root as DgrBridgeServer and the native startup log.
            string? localApp = Environment.GetEnvironmentVariable("LOCALAPPDATA");
            if (string.IsNullOrWhiteSpace(localApp)) localApp = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            if (string.IsNullOrWhiteSpace(localApp)) localApp = Path.GetTempPath();
            return Path.Combine(localApp, "Coopanion", "dgr-bridge.json");
        }

        public static DiscoveryInfo? TryReadDiscovery(string path)
        {
            try
            {
                if (!File.Exists(path)) return null;
                string raw = File.ReadAllText(path, Encoding.UTF8);
                DiscoveryInfo? info = JsonSerializer.Deserialize<DiscoveryInfo>(raw, JsonOpts);
                if (info == null || info.Port <= 0 || string.IsNullOrWhiteSpace(info.Token)) return null;
                return info;
            }
            catch
            {
                return null;
            }
        }

        public async Task RunLoopAsync(CancellationToken ct, bool mockMode = false)
        {
            if (!mockMode && !_inProcessNativeMode)
            {
                _overrideMonitor.Start(_supervisor.Config.EmergencyStopHotkey);
            }

            try
            {
                string? attachFailure = null;
                string? farmId = Environment.GetEnvironmentVariable("DGR_FARM_ID");
                string? slot = Environment.GetEnvironmentVariable("DGR_FARM_SLOT");
                bool reconnect = _inProcessNativeMode && farmId == null && slot == null;
                string? usedToken = null;
                while (!ct.IsCancellationRequested)
                {
                    DiscoveryInfo? disc = TryReadDiscovery(_discoveryPath);
                    if (_inProcessNativeMode && (disc is not { V: 1, Port: > 0 and <= 65535, Token.Length: 64 } ||
                        !disc.Token.All(Uri.IsHexDigit) || disc.FarmId != farmId || disc.Slot != slot ||
                        disc.Token == usedToken))
                    {
                        if (_nativeMode == NativeMode.Waiting)
                        {
                            _hostLease?.Invoke(false);
                            _nativeMode = NativeMode.WatchWaiting;
                            LogMessage(reconnect ? "[F1b] waiting for fresh discovery (watch only)" :
                                "[F1b] missing or invalid farm discovery");
                        }
                        if (!reconnect) return;
                        disc = null;
                    }
                    if (disc == null)
                    {
                        await Task.Delay(1000, ct);
                        continue;
                    }

                    if (!mockMode && !_inProcessNativeMode && !_reader.IsAttached && !_reader.TryAttach(out string status))
                    {
                        if (status != attachFailure) LogMessage($"[dgr-ue5-probe] {status}");
                        attachFailure = status;
                        await Task.Delay(1000, ct);
                        continue;
                    }
                    attachFailure = null;
                    using var ws = new ClientWebSocket();
                    ws.Options.Proxy = null;
                    using var linkedCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                    bool pet = reconnect && disc.WatchOnly;
                    if (pet && _nativeMode == NativeMode.Waiting)
                    {
                        _hostLease?.Invoke(false);
                        _nativeMode = NativeMode.WatchWaiting;
                    }
                    // A silent pet must not pin the client forever. Leave the
                    // original host's pre-welcome HOLD/menu flow untimed.
                    bool watchOnly = _nativeMode == NativeMode.WatchWaiting;
                    if (watchOnly) linkedCts.CancelAfter(5000);
                    Task? recvTask = null;
                    try
                    {
                        var uri = new Uri($"ws://127.0.0.1:{disc.Port}/bridge");
                        await ws.ConnectAsync(uri, linkedCts.Token);

                        await SendJsonAsync(ws, new
                        {
                            type = "hello",
                            v = 1,
                            token = disc.Token,
                            farmId = disc.FarmId,
                            slot = disc.Slot,
                            gamePid = _inProcessNativeMode ? Environment.ProcessId : (int?)null,
                            modVersion = _inProcessNativeMode ? HostModVersion(pet) : "0.4.0-ue5-probe-m2",
                            buildVersion = _inProcessNativeMode && !pet ? NativeModVersion : null,
                            gameVersion = mockMode ? Ue5Offsets.Default.GameVersion : _reader.GameVersion,
                            capabilities = new
                            {
                                probe = true,
                                menuProbe = _inProcessNativeMode && !watchOnly ? true : (bool?)null,
                                femmeTakeover = _stage?.SupportsFemme == true,
                                emotionTrigger = false,
                                inGameSubtitle = _stage?.SupportsSubtitle == true,
                                discreteActuator = !watchOnly,
                                visualRescue = !_inProcessNativeMode,
                                inProcessNative = _inProcessNativeMode ? true : (bool?)null,
                                backgroundExecution = _inProcessNativeMode && !watchOnly ? true : (bool?)null,
                                directSearchInteract = _inProcessNativeMode && !watchOnly ? true : (bool?)null,
                                routeH3 = _inProcessNativeMode && !watchOnly && _supervisor is InProcessNativeSupervisor ? true : (bool?)null,
                                tableH3 = _inProcessNativeMode && !watchOnly && _supervisor is InProcessNativeSupervisor ? true : (bool?)null,
                                timeDilation = _inProcessNativeMode && !watchOnly,
                                coinFlipSnipe = _inProcessNativeMode && !watchOnly ? true : (bool?)null
                            },
                            mySide = "player",
                            companionSide = "femme"
                        }, linkedCts.Token);
                        if (reconnect) usedToken = disc.Token;

                        var link = new Link(_stage);
                        lock (_supervisorLock)
                        {
                            _link = link;
                            _prev = null;
                            _lastStateHash = _lastAdviceKey = _pendingAdviceKey = string.Empty;
                        }
                        LogMessage($"[{(_inProcessNativeMode ? "dgr-inprocess" : "dgr-ue5-probe")}] connected to 127.0.0.1:{disc.Port}");

                        recvTask = ReceiveLoopAsync(ws, linkedCts, link, reconnect);

                        if (mockMode)
                        {
                            await RunMockBurstAsync(ws, linkedCts.Token);
                            await ws.CloseAsync(WebSocketCloseStatus.NormalClosure, "mock_done", CancellationToken.None);
                            return;
                        }

                        if (_inProcessNativeMode)
                        {
                            while (!linkedCts.IsCancellationRequested && ws.State == WebSocketState.Open)
                            {
                                var message = await link.TakeAsync(linkedCts.Token);
                                if (message is WalkNotice walk)
                                {
                                    if (walk.Walk != null && (!link.Walking.Current(walk) || !_wsConnected ||
                                        link != _link || _nativeMode != NativeMode.Autopilot || _hostLease == null ||
                                        _supervisor is not InProcessNativeSupervisor { NeedsRoomPose:true } ||
                                        DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()-walk.SampleMs is < 0 or > 200))
                                        continue;
                                    await SendJsonAsync(ws, walk.Payload(), linkedCts.Token);
                                }
                                else if (message is Frame item)
                                {
                                    await EmitDeltaAndStateAsync(ws, item.Snap, linkedCts.Token, item);
                                }
                                else if (message is SeatRequest request)
                                {
                                    // The normal frame may be skipped or arrive later. Publish this activation's
                                    // view first, including a changed legal set during a double selection.
                                    LiveSnapshot? prev;
                                    lock (_supervisorLock)
                                    {
                                        if (link.SeatEpoch != request.SeatEpoch || !_supervisor.Config.CanChooseGlass ||
                                            link.Seat?.Pending(request.Token, Environment.TickCount64) != true) continue;
                                        prev = _prev;
                                        _prev = request.Snap;
                                    }
                                    await EmitFemmeAsync(ws, request.Snap, prev, linkedCts.Token);
                                    object? payload;
                                    lock (_supervisorLock)
                                    {
                                        if (link.SeatEpoch != request.SeatEpoch || !_supervisor.Config.CanChooseGlass) continue;
                                        payload = link.Seat.Request(request.Snap, request.Token, Environment.TickCount64);
                                    }
                                    if (payload != null) await SendJsonAsync(ws, payload, linkedCts.Token);
                                }
                                else await SendJsonAsync(ws, message, linkedCts.Token);
                            }
                        }
                        else
                        {
                            while (!linkedCts.IsCancellationRequested && ws.State == WebSocketState.Open)
                            {
                                // A new game process needs a new hello and a fresh profile.
                                if (!_reader.IsAttached)
                                {
                                    _inputDriver.ReleaseAllHeldKeys();
                                    _overrideMonitor.Armed = false;
                                    linkedCts.Cancel();
                                    break;
                                }
                                if (!_wsConnected)
                                {
                                    await Task.Delay(50, linkedCts.Token);
                                    continue;
                                }
                                _reader.FemmeView = _supervisor.Config.IsFemmeView;
                                LiveSnapshot? snap = _reader.TryReadSnapshot();
                                if (snap != null)
                                {
                                    await EmitDeltaAndStateAsync(ws, snap, linkedCts.Token);
                                }
                                else
                                {
                                    _inputDriver.ReleaseAllHeldKeys();
                                    _overrideMonitor.Armed = false;
                                }
                                await Task.Delay(_intervalMs, linkedCts.Token);
                            }
                        }

                    }
                    catch (OperationCanceledException) when (ct.IsCancellationRequested)
                    {
                        break;
                    }
                    catch (Exception ex)
                    {
                        _wsConnected = false;
                        _pendingGameThreadTimeReset = true;
                        if (!_inProcessNativeMode)
                        {
                            _inputDriver.ReleaseAllHeldKeys();
                            _overrideMonitor.Armed = false;
                        }
                        LogMessage($"[{(_inProcessNativeMode ? "dgr-inprocess" : "dgr-ue5-probe")}] link ended: {ex.GetType().Name}");
                    }
                    finally
                    {
                        if (_inProcessNativeMode) _hostLease?.Invoke(false);
                        lock (_supervisorLock)
                        {
                            _wsConnected = false;
                            _pendingGameThreadTimeReset = true;
                            _link = null;
                        }
                        await linkedCts.CancelAsync();
                        if (recvTask != null) await recvTask;
                        if (reconnect)
                        {
                            lock (_supervisorLock)
                            {
                                _wsConnected = false;
                                _nativeMode = NativeMode.WatchWaiting;
                            }
                        }
                    }
                    if (_inProcessNativeMode && !reconnect) return;
                    await Task.Delay(1500, ct);
                }
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { }
            finally
            {
                _wsConnected = false;
                _pendingGameThreadTimeReset = true;
                if (!_inProcessNativeMode)
                {
                    _inputDriver.ReleaseAllHeldKeys();
                    _overrideMonitor.Armed = false;
                }
            }
        }

        private async Task RunMockBurstAsync(ClientWebSocket ws, CancellationToken ct)
        {
            var mockCheck = new TrickCardInstance(
                "sk_0_1", "check", "查验 Lv.1", Level: 1, MinDrunkReq: 1, CoinCost: 0,
                RawDescZh: GameCatalog.FormatEffectDescZh("check", 1), UnlockedLevel: 1, RequiresUnopenedGlass: true);
            var mockState = new TableState(
                RoundIndex: 1,
                TurnIndex: 2,
                CupOrderEpoch: 1,
                Phase: TurnPhase.TrickAndDrink,
                CurrentActor: Seat.Player,
                Player: new SeatState(Seat.Player, Drunk: 5, Cap: 15, Coins: 30, HandTricks: new[] { mockCheck }),
                Femme: new SeatState(Seat.Femme, Drunk: 4, Cap: 12, Coins: -1),
                ActiveRule: new ActiveFemmeRule("double", "双倍", ProofMultiplier: 2, CoinMultiplier: 2),
                RemainingPool: new[]
                {
                    new BottleSpec("hellmouth", "地狱味美思", 1),
                    new BottleSpec("hellmouth", "地狱味美思", 1),
                    new BottleSpec("hellquila", "地狱龙舌兰", 5)
                },
                Cups: new[]
                {
                    new CupSlot(0, Consumed: false),
                    new CupSlot(1, Consumed: false),
                    new CupSlot(2, Consumed: false)
                }
            );
            var solver = new ExpectiminimaxSolver(_registry);
            SolveReport rep = solver.Solve(mockState, Seat.Player, RuleConfig.Default, new SolveBudget(MaxNodes: 15_000, MaxDepth: 8, MaxTimeMs: 35, TopK: 3));
            SolverAdviceItem[] topK = rep.RankedCandidates
                .Take(3)
                .Select((c, idx) => new SolverAdviceItem(
                    Rank: idx + 1,
                    ActionId: c.Action.ActionId,
                    LabelZh: c.Action.LabelZh.Replace("0号杯", "左杯").Replace("1号杯", "中杯").Replace("2号杯", "右杯"),
                    WinProb: Math.Round(c.WinProb, 4),
                    ImmediateBustProb: Math.Round(c.ImmediateBustProb, 4),
                    ExpectedSelfDrunkDelta: Math.Round(c.ExpectedSelfDrunkDelta, 2),
                    RiskTag: c.RiskTag == RiskTag.InfoGain ? "info_gain" : c.RiskTag.ToString().ToLowerInvariant(),
                    ReasonZh: c.ShortReasonZh
                ))
                .ToArray();

            await Task.Delay(120, ct);
            await SendJsonAsync(ws, new
            {
                type = "state",
                seq = ++_seq,
                ts = DateTimeOffset.Now.ToString("O"),
                inMatch = true,
                phase = "trick_and_drink",
                round = 1,
                turn = 2,
                cupOrderEpoch = 1,
                currentActor = "player",
                sceneLabel = "Lv.1 第1轮 第2回合 (mock)",
                player = new
                {
                    drunk = 5,
                    cap = 15,
                    coins = 30,
                    tricks = new[]
                    {
                        new
                        {
                            instanceId = "sk_0_1",
                            ruleId = "check",
                            name = "查验 Lv.1",
                            level = 1,
                            unlockedLevel = 1,
                            minDrunkReq = 1,
                            coinCost = 0,
                            usable = true,
                            rawDesc = mockCheck.RawDescZh
                        }
                    }
                },
                femme = new { drunk = 4, cap = 12, coins = -1, tricks = Array.Empty<object>() },
                activeRule = new { ruleId = "double", name = "双倍", proofMultiplier = 2, coinMultiplier = 2 },
                trickTaxCoinCost = 0,
                remainingPool = new[]
                {
                    new { bottleId = "hellmouth", baseProof = 1, effectiveProof = 2, isSpecial = false },
                    new { bottleId = "hellmouth", baseProof = 1, effectiveProof = 2, isSpecial = false },
                    new { bottleId = "hellquila", baseProof = 5, effectiveProof = 10, isSpecial = false }
                },
                cups = new[]
                {
                    new { slot = 0, label = "左杯", consumed = false, knownEffectiveProof = (int?)null, knowledgeSource = "unknown", expectedProof = 4.6667, playerBustProb = 0.333333, femmeBustProb = 0.333333, proofDistribution = new Dictionary<string, double> { ["2"] = 0.6667, ["10"] = 0.3333 } },
                    new { slot = 1, label = "中杯", consumed = false, knownEffectiveProof = (int?)null, knowledgeSource = "unknown", expectedProof = 4.6667, playerBustProb = 0.333333, femmeBustProb = 0.333333, proofDistribution = new Dictionary<string, double> { ["2"] = 0.6667, ["10"] = 0.3333 } },
                    new { slot = 2, label = "右杯", consumed = false, knownEffectiveProof = (int?)null, knowledgeSource = "unknown", expectedProof = 4.6667, playerBustProb = 0.333333, femmeBustProb = 0.333333, proofDistribution = new Dictionary<string, double> { ["2"] = 0.6667, ["10"] = 0.3333 } }
                },
                solverSeat = "player",
                solverBaselineWinProb = Math.Round(rep.BaselineWinProb, 4),
                solverTopK = topK
            }, ct);
            await SendJsonAsync(ws, new
            {
                type = "event",
                kind = "match_started",
                round = 1,
                turn = 2,
                summaryZh = "UE5 探针联调自检：Lv.1 第1轮开局（双倍规则，3杯待选）"
            }, ct);
            await SendJsonAsync(ws, new
            {
                type = "event",
                kind = "turn_advice",
                round = 1,
                turn = 2,
                actor = "player",
                highPriority = true,
                summaryZh = $"参谋算账(你5/15 vs 梵4/12,双倍)｜酒池:[2°,2°,10°]｜左/中/右均未明(每杯 2°占67%/10°占33%,你爆率33%,梵爆率33%)｜手牌:查验 Lv.1({mockCheck.RawDescZh})｜Top-3:{FormatAdviceList(topK, new[] { mockCheck })}"
            }, ct);
            await Task.Delay(300, ct);
        }

        private async Task EmitFemmeAsync(ClientWebSocket ws, LiveSnapshot s, LiveSnapshot? prev, CancellationToken ct)
        {
            var board = System.Text.Json.JsonSerializer.SerializeToNode(
                FemmeView.Board(s, _stage?.SupportsFemme == true), JsonOpts)!.AsObject();
            string key = board.ToJsonString(JsonOpts);
            if (key != _lastStateHash || DateTime.UtcNow - _lastStateSentUtc >= TimeSpan.FromSeconds(5))
            {
                _lastStateHash = key;
                _lastStateSentUtc = DateTime.UtcNow;
                board["type"] = "state";
                board["seq"] = ++_seq;
                board["ts"] = DateTimeOffset.UtcNow.ToString("O");
                await SendJsonAsync(ws, board, ct);
            }
            if (!s.InMatch || prev == null) return;
            if ((!prev.PlayerBusted && s.PlayerBusted) || (!prev.FemmeBusted && s.FemmeBusted))
            {
                string? winner = s.FemmeBusted == s.PlayerBusted ? null : s.FemmeBusted ? "player" : "femme";
                await SendJsonAsync(ws, new
                {
                    type = "event", view = "femme", kind = "round_ended", s.Round, s.Turn, winner,
                    loser = winner == null ? null : winner == "player" ? "femme" : "player",
                    summaryZh = $"玩家{s.PlayerDrunk}/{s.PlayerCap}，女主席{s.FemmeDrunk}/{s.FemmeCap}"
                }, ct);
            }
            else if (prev.InMatch && prev.Round == s.Round &&
                     (prev.PlayerDrunk != s.PlayerDrunk || prev.FemmeDrunk != s.FemmeDrunk))
            {
                await SendJsonAsync(ws, new
                {
                    type = "event", view = "femme", kind = "cup_drunk", s.Round, s.Turn,
                    summaryZh = $"醉酒度：玩家{s.PlayerDrunk}/{s.PlayerCap}，女主席{s.FemmeDrunk}/{s.FemmeCap}"
                }, ct);
            }
        }

        // The first rising Status.Busted edge can still turn into a tie.
        // Publish only the active result ability consistent with both flags.
        private static string? WatchBust(LiveSnapshot snap)
        {
            if (!snap.InMatch || snap.Phase != "round_settling") return null;
            return (snap.NativeHandles?.ActiveMainGameStateClass, snap.PlayerBusted, snap.FemmeBusted) switch
            {
                ("GA_MainGameState_BustPlayer_C", true, false) or
                ("GA_MainGameState_BustBartender_C", false, true) or
                ("GA_MainGameState_BustBoth_C", true, true) => snap.NativeHandles.ActiveMainGameStateClass,
                _ => null
            };
        }

        private async Task EmitDeltaAndStateAsync(
            ClientWebSocket ws,
            LiveSnapshot snap,
            CancellationToken ct,
            Frame? precomputedTick = null)
        {
            LiveSnapshot? prev;
            bool femme;
            lock (_supervisorLock)
            {
                if (_inProcessNativeMode && _nativeMode != NativeMode.Autopilot)
                {
                    if (_nativeMode != NativeMode.Watch || precomputedTick?.TickOut != WatchOutput ||
                        precomputedTick.RescueToken != null) return;
                    femme = false;
                }
                else femme = _supervisor.Config.IsFemmeView;
                if (precomputedTick != null ? _link?.ViewEpoch != precomputedTick.ViewEpoch : femme != _reader.FemmeView) return;
                prev = _prev;
                _prev = snap;
            }
            if (femme)
            {
                await EmitFemmeAsync(ws, snap, prev, ct);
                return;
            }

            SupervisorTickOutput tickOut;
            string? activeRescueToken;
            if (precomputedTick != null)
            {
                tickOut = precomputedTick.TickOut;
                activeRescueToken = precomputedTick.RescueToken;
            }
            else
            {
                lock (_supervisorLock)
                {
                    AutopilotRuntimeConfig cfg = _supervisor.Config;
                    _overrideMonitor.Armed =
                        cfg.IsAutopilotMode &&
                        cfg.AllowAutopilotInput &&
                        !cfg.AutopilotPaused &&
                        !_supervisor.IsHumanTakeoverPaused &&
                        _supervisor.Status is not (AutopilotStatusId.Stopped or AutopilotStatusId.Degraded);
                    tickOut = _supervisor.Tick(snap, _reader.AttachedPid);
                    activeRescueToken = _supervisor.ActiveRescueToken;
                }
            }

            if (tickOut.TableResult is { } result)
                await SendJsonAsync(ws, new { type = "event", kind = "table_result", snap.Round, snap.Turn,
                    tableDecision = result, summaryZh = $"#{result.RequestId} {result.Source} {result.ActionId} {result.Reason}" }, ct);
            if (tickOut.NewDecisionRequest is { TableStage: null } decReq)
            {
                await SendJsonAsync(ws, new
                {
                    type = "decision_request",
                    turnToken = decReq.TurnToken,
                    deadlineMs = decReq.WaitForever ? 0 : decReq.TimeoutMs,
                    waitForever = decReq.WaitForever,
                    actor = "player",
                    phase = decReq.Phase,
                    round = decReq.Round,
                    turn = decReq.Turn,
                    cupOrderEpoch = decReq.CupOrderEpoch,
                    boardSummaryZh = $"{decReq.PromptZh}｜你{snap.PlayerDrunk}/{snap.PlayerCap}(币{snap.PlayerCoins}) vs 梵{snap.FemmeDrunk}/{snap.FemmeCap}",
                    fallbackActionId = decReq.FallbackActionId ?? decReq.LegalActions.FirstOrDefault()?.ActionId ?? "drink:cup_0",
                    legalActions = decReq.LegalActions.Select(a => new
                    {
                        actionId = a.ActionId,
                        labelZh = a.LabelZh
                    }).ToArray(),
                    solverTopK = (snap.SolverTopK ?? Array.Empty<SolverAdviceItem>()).Take(3).Select(c => new
                    {
                        rank = c.Rank,
                        actionId = AutopilotGuardrails.CanonicalActionId(c.ActionId),
                        labelZh = c.LabelZh,
                        winProb = c.WinProb,
                        immediateBustProb = c.ImmediateBustProb,
                        expectedSelfDrunkDelta = c.ExpectedSelfDrunkDelta,
                        riskTag = c.RiskTag,
                        reasonZh = c.ReasonZh
                    }).ToArray()
                }, ct);
            }

            if (!_inProcessNativeMode && tickOut.NewVisualRescue is { } vr)
            {
                ScreenCaptureResult cap = _capturer.CaptureGameClient(_reader.AttachedPid, showGrid: true);
                if (cap.Ok)
                {
                    _consecutiveRescueCaptureFails = 0;
                }
                else
                {
                    _consecutiveRescueCaptureFails++;
                }

                await SendJsonAsync(ws, new
                {
                    type = "rescue_request",
                    rescueToken = vr.RescueToken,
                    reasonCode = vr.ReasonCode,
                    diagnosticZh = vr.DiagnosticZh,
                    stepsUsed = vr.StepsUsed,
                    maxSteps = vr.MaxSteps,
                    phase = vr.Phase,
                    round = vr.Round,
                    turn = vr.Turn,
                    width = cap.Width,
                    height = cap.Height,
                    captureMethod = cap.Method,
                    screenshotBase64 = cap.Ok && cap.JpegBytes != null ? Convert.ToBase64String(cap.JpegBytes) : null,
                    captureErrorZh = cap.Ok ? null : cap.ErrorZh
                }, ct);

                if (!cap.Ok && _consecutiveRescueCaptureFails >= 2)
                {
                    lock (_supervisorLock)
                    {
                        _supervisor.DegradeToAdvisor(cap.ErrorZh ?? "连续截屏失败，已降级为参谋观战");
                    }
                }
            }

            if (_inProcessNativeMode && !string.IsNullOrEmpty(tickOut.ExecutedKeySummary))
            {
                foreach (var message in NativeActionEvents(snap, tickOut))
                    await SendJsonAsync(ws, message, ct);
            }
            if (tickOut.StatusChanged && tickOut.HighPriorityAlert)
            {
                await SendEventAsync(ws, "autopilot_status", snap, tickOut.DetailZh, true, ct);
            }

            int proofMult = Math.Max(1, snap.ActiveRule.ProofMultiplier);
            if (snap.ComboRules.Any(r => r.ProofMultiplier > proofMult))
            {
                proofMult = Math.Max(proofMult, snap.ComboRules.Max(r => r.ProofMultiplier));
            }

            string ruleLabel = snap.ComboRules.Count > 0
                ? $"{snap.ActiveRule.DisplayNameZh}+{string.Join("+", snap.ComboRules.Select(r => r.DisplayNameZh))}"
                : snap.ActiveRule.DisplayNameZh;
            var ruleDescs = new List<string>();
            string primaryRuleDesc = GameCatalog.FormatFemmeRuleDescZh(snap.ActiveRule.RuleId);
            if (!string.IsNullOrEmpty(primaryRuleDesc)) ruleDescs.Add(primaryRuleDesc);
            foreach (ActiveFemmeRule cr in snap.ComboRules)
            {
                string cd = GameCatalog.FormatFemmeRuleDescZh(cr.RuleId);
                if (!string.IsNullOrEmpty(cd)) ruleDescs.Add(cd);
            }
            string? combinedRuleDesc = ruleDescs.Count > 0 ? string.Join("；", ruleDescs) : null;

            string knownSig = string.Join(",", snap.CupPosteriors.Select(c =>
            {
                string proof = c.Consumed
                    ? "X"
                    : (c.KnownEffectiveProof.HasValue
                        ? $"{c.KnownEffectiveProof.Value}{(c.KnowledgeSource == CupKnowledgeSource.Revealed ? 'R' : c.KnowledgeSource == CupKnowledgeSource.Deduced ? 'D' : 'K')}"
                        : "?");
                return $"{c.SlotIndex}:{proof}:{PlayerDrinkId(snap, c)}";
            }));
            string usedTricksSig = snap.TurnUsedTricks != null && snap.TurnUsedTricks.Count > 0
                ? string.Join(";", snap.TurnUsedTricks)
                : "";
            string tricksStateSig = string.Join(",", snap.PlayerTricks.Select(t => $"{t.InstanceId}:{t.Level}:{(byte)t.DenyReason}:{(t.IsSealed ? 'S' : '_')}:{(t.IsFaceDown ? 'F' : '_')}"));
            string rackSig = snap.RackPreview != null
                ? $"{snap.RackPreview.RerollCoinCost}/{snap.RackPreview.FreeRerollsRemaining}:{string.Join(",", snap.RackPreview.Bottles.Select(b => $"{b.BottleId}@{b.BaseProof}"))}"
                : "";
            string ruleSugSig = snap.RuleSuggestion != null
                ? AutopilotGuardrails.RuleOfferKey(snap.RuleSuggestion)
                : "";
            string expSig = snap.Exploration != null
                ? $"{snap.Exploration.RemainingSearchCount}/{snap.Exploration.MaxSearchCount}:{(snap.Exploration.RadarEnabled ? 'R' : '_')}:{(snap.Exploration.BarDrinkUsed ? 'D' : '_')}:{(snap.Exploration.FamInRoom ? 'F' : '_')}:{snap.Exploration.OwnedCursedSoulCount}:{snap.Exploration.OneNightCount}:{snap.Exploration.ActiveUnfoundRabbitCount}:{snap.Exploration.ActiveSoulChoice?.SoulKey ?? ""}:{snap.Exploration.ActiveSoulChoice?.EffectiveCoinCost ?? 0}:{snap.Exploration.RadarTargets?.Count ?? 0}:{snap.Exploration.AdvisoriesZh?.Count ?? 0}"
                : "";
            if (snap.PendingSouls != null) expSig += $"|{snap.Exploration?.PendingNextRoundSoulCount}:{string.Join(",", snap.PendingSouls)}";
            string planSig = snap.EndingPlan != null
                ? $"{snap.EndingPlan.RequestedTarget}:{snap.EndingPlan.ResolvedEndingKey}:{snap.EndingPlan.ObjectiveProtocolId}:{(snap.EndingPlan.RouteBlocked ? 'B' : '_')}:{snap.EndingPlan.StageSummaryZh}:{snap.EndingPlan.NextActionZh}"
                : "";
            string top1Sig = snap.SolverTopK != null && snap.SolverTopK.Count > 0 ? $"{snap.SolverTopK[0].ActionId}:{snap.SolverTopK[0].WinProb:F2}" : "";
            string focusSig = snap.UiFocus != null
                ? $"{snap.UiFocus.SelectedCupSlot?.ToString() ?? "_"}:{snap.UiFocus.ActiveSubWidgetClass ?? snap.UiFocus.ActiveWidgetClass ?? "_"}:{snap.UiFocus.HandChoiceSide ?? "_"}:{snap.UiFocus.FocusedChoiceIndex?.ToString() ?? "_"}:{(snap.UiFocus.DialogueVisible ? 1 : 0)}:{(snap.UiFocus.IsDangerSaveResetModal ? 'D' : '_')}:{(snap.UiFocus.IsGameMenuOpen ? 'M' : '_')}"
                : "";
            if (_nativeMode == NativeMode.Autopilot && snap.UiFocus is { } dialogue)
                focusSig += $"|{dialogue.DialogueRequestId}:{dialogue.DialogueWaitingForNext}:{snap.NativeHandles?.InteractingSpotId}:{snap.NativeHandles?.InfoOkButtonPtr is > 0}:{snap.NativeHandles?.InfoReady}:{snap.NativeHandles?.InfoConfirmed}:{snap.NativeHandles?.InfoBlocked}";
            if (snap.Story is { } story)
                focusSig += $"|{story.DirectorEvent}:{story.LevelAdvanced}:{story.Wins}:{story.LeftText}:{story.ClearedEnding}:{story.GlassResult}:" +
                    string.Join(",", story.Keys) + "/" + string.Join(",", story.Returned) + "/" + string.Join(",", story.Spit) + "/" +
                    string.Join(",", story.Scripts.Select(c => c.Asset + "." + c.Command + "." + c.SourceProof + "." + c.ChoiceBound)) + "/" + story.ToastProbe + "/" +
                    string.Join(",", story.Registered.Select(a => $"{a.Class}:{a.Label}:{a.Picked}:{a.PickReady}")) + "/" + string.Join(",", story.RunEndings);
            var room = snap.Story?.Room;
            var clip = _nativeMode == NativeMode.Autopilot ? snap.NativeHandles?.BattleMovie : null;
            if (clip != null) focusSig += $"|movie={clip.Kind},{clip.Available},{clip.Pressed},{clip.Focused}";
            if (room != null)
                focusSig += $"|{room.PlayerInside}:{room.FamInside}:{room.Morning}:{room.Door != 0}:{room.Focused}:{room.MenuBound}";
            string discardSig = snap.IsDiscardMode ? $"D{snap.DiscardSelectedCount}/{snap.DiscardRequiredCount}" : "_";
            bool watch = _nativeMode == NativeMode.Watch;
            string? bust = watch ? WatchBust(snap) : null;
            if (watch)
            {
                // An ability, progress or passive timer may be the only delta.
                // Keep the legacy solver/request deduplication unchanged.
                focusSig += $"|{bust}|{(snap.Progress == null ? "" : SerializePayload(snap.Progress))}";
                foreach (var t in snap.PlayerTricks)
                    if (t.IsPassive && !t.IsFaceDown) tricksStateSig += $"|{t.InstanceId}:{t.AutoRemoveRemainTurn}";
            }
            string stateHash = $"{snap.InMatch}|{snap.GameLevel}|{snap.Round}|{snap.Turn}|{snap.Phase}|{snap.CurrentActor}|{snap.PlayerDrunk}/{snap.PlayerCap}:{snap.PlayerCoins}|H{snap.PlayerHandLimit}:{snap.PlayerHandOverflowCount}:{discardSig}|{snap.FemmeDrunk}/{snap.FemmeCap}|{ruleLabel}|{snap.TrickTaxCoinCost}|{snap.RequiredAlcoholAddition}|{snap.SoulRequiredAlcoholOffset}|{snap.PlayerLiverReduction}/{snap.PlayerBadBuzzAddition}|{knownSig}|{usedTricksSig}|{tricksStateSig}|{rackSig}|{ruleSugSig}|{expSig}|{planSig}|{snap.FamRuleGauge}|{top1Sig}|{tickOut.Status}|{activeRescueToken ?? ""}|{focusSig}";
            bool changed = stateHash != _lastStateHash;
            bool heartbeatDue = (DateTime.UtcNow - _lastStateSentUtc).TotalSeconds >= 5.0;

            var decision = tickOut.NewDecisionRequest;
            bool tableRequest = decision?.TableStage != null;
            if (changed || heartbeatDue || tableRequest)
            {
                _lastStateHash = stateHash;
                _lastStateSentUtc = DateTime.UtcNow;

                var playerStatuses = new List<string>();
                if (snap.PlayerLiverReduction > 0) playerStatuses.Add($"恶魔之肝:-{snap.PlayerLiverReduction}");
                if (snap.PlayerBadBuzzAddition > 0) playerStatuses.Add($"烂醉:+{snap.PlayerBadBuzzAddition}");
                if (snap.SoulRequiredAlcoholOffset != 0) playerStatuses.Add($"灵魂门槛:{snap.SoulRequiredAlcoholOffset:+#;-#;0}");
                if (snap.TrickTaxCoinCost > 0) playerStatuses.Add($"诡计税:{snap.TrickTaxCoinCost}币");

                await SendJsonAsync(ws, new
                {
                    type = "state",
                    seq = ++_seq,
                    ts = DateTimeOffset.Now.ToString("O"),
                    inMatch = snap.InMatch,
                    gameLevel = snap.GameLevel,
                    phase = snap.Phase,
                    round = snap.Round,
                    turn = snap.Turn,
                    cupOrderEpoch = snap.CupOrderEpoch,
                    currentActor = snap.CurrentActor,
                    sceneLabel = snap.SceneLabel,
                    transition = _nativeMode == NativeMode.Autopilot && snap.NativeHandles is { } h &&
                        (snap.Phase is "round_settling" or "bottle_rack_setup" or "bar_exploration" or "unknown" ||
                            snap.Story?.InStory == true || snap.Phase == "femme_rule_reveal") ? new
                    {
                        ability = h.ActiveMainGameStateClass,
                        abilityPhase = h.ActiveMainGameStatePhase,
                        directorEvent = snap.Story?.DirectorEvent,
                        advanced = snap.Story?.LevelAdvanced,
                        wins = snap.Story?.Wins,
                        scripts = snap.Story?.Scripts.Select(c => new { id = c.SourceProof == null ? c.Asset : "?",
                            command = c.Command, continuedId = c.SourceProof == null ? null : c.Asset,
                            sourceProof = c.SourceProof, choiceBound = c.ChoiceBound }),
                        toastProbe = snap.Story?.ToastProbe,
                        nested = snap.Story?.Nested.ToString(),
                        registered = snap.Story?.Registered.Select(a => new { actor = a.Class, label = a.Label, picked = a.Picked, pickReady = a.PickReady }),
                        keys = snap.Story?.Keys, returned = snap.Story?.Returned, spit = snap.Story?.Spit,
                        runEndings = snap.Story?.RunEndings, clearedEnding = snap.Story?.ClearedEnding,
                        leftText = snap.Story?.LeftText, explicitNext = snap.Story?.ExplicitNext,
                        glassResult = snap.Story?.GlassResult,
                        room = room == null ? null : new
                        {
                            inside = room.PlayerInside, fam = room.FamInside, morning = room.Morning,
                            door = room.Door == 0 ? 0 : room.PlayerInside ? 26 : 2,
                            focused = room.Focused, bound = room.MenuBound
                        },
                        search = h.SearchBinding,
                        emptySelector = h.EmptyResumeSelector ? true : (bool?)null,
                        searchEvent = h.IsSearchEventScene,
                        interacting = h.CurrentInteractingObjectPtr != 0,
                        stool = h.ActiveSearchSpotIds?.Contains(13) == true,
                        spot = h.InteractingSpotId,
                        soulOffer = snap.Exploration?.ActiveSoulChoice != null && h.IsSoulHandChoice(snap.UiFocus),
                        levelUpOk = snap.UiFocus?.ActiveWidgetClass == "WB_LevelUpOk_C" && h.InfoOkButtonPtr != 0,
                        levelUpReady = snap.UiFocus?.ActiveWidgetClass == "WB_LevelUpOk_C" && h.InfoReady,
                        levelUpConfirmed = snap.UiFocus?.ActiveWidgetClass == "WB_LevelUpOk_C" && h.InfoConfirmed,
                        okBound = h.InfoOkButtonPtr != 0,
                        infoReady = h.InfoReady,
                        infoConfirmed = h.InfoConfirmed,
                        infoBlocked = h.InfoBlocked,
                        nav = h.UINavPcPtr != 0,
                        hand = h.HandCardsWidgetPtr != 0
                    } : bust == null ? null : (object)new { ability = bust },
                    pendingSouls = snap.PendingSouls,
                    battleMovie = clip == null ? null : new
                    {
                        clip.Kind, clip.Available, clip.Pressed, clip.Focused
                    },
                    // An official Continue can spend minutes in bar scripts
                    // before the first decision. Report the actual save mode
                    // and inventory on the possessed bar, independent of input.
                    tableProgress = watch || tableRequest || (_nativeMode == NativeMode.Autopilot &&
                        !snap.InMatch && snap.Phase == "bar_exploration" && snap.Exploration != null &&
                        snap.NativeHandles?.SearchPlayerPossessed == true) ? snap.Progress : null,
                    trickTaxCoinCost = snap.TrickTaxCoinCost,
                    restrictions = snap.ActiveRestrictions != null && snap.ActiveRestrictions.Count > 0 ? snap.ActiveRestrictions : null,
                    isDiscardMode = snap.IsDiscardMode ? true : (bool?)null,
                    discardRequiredCount = snap.IsDiscardMode ? snap.DiscardRequiredCount : (int?)null,
                    discardSelectedCount = snap.IsDiscardMode ? snap.DiscardSelectedCount : (int?)null,
                    player = new
                    {
                        drunk = snap.PlayerDrunk,
                        cap = snap.PlayerCap,
                        coins = snap.PlayerCoins,
                        handLimit = snap.PlayerHandLimit,
                        baseHandLimit = snap.PlayerBaseHandLimit,
                        soulHandLimitBonus = snap.PlayerSoulHandLimitBonus != 0 ? snap.PlayerSoulHandLimitBonus : (int?)null,
                        handOverflowCount = snap.PlayerHandOverflowCount > 0 ? snap.PlayerHandOverflowCount : (int?)null,
                        discardRewardCoinsPerCard = snap.DiscardRewardCoinsPerCard > 0 ? snap.DiscardRewardCoinsPerCard : (int?)null,
                        statuses = playerStatuses.Count > 0 ? playerStatuses.ToArray() : null,
                        tricks = snap.PlayerTricks.Select(t =>
                        {
                            int effReq = t.GetEffectiveMinDrunkReq(
                                snap.PlayerCap,
                                snap.RequiredAlcoholAddition,
                                snap.RequiredAlcoholMultiplier,
                                snap.SoulRequiredAlcoholOffset);
                            bool usable = !t.IsPassive && t.DenyReason == TrickUseDenyReason.None;
                            string? denyText = t.DenyReason == TrickUseDenyReason.None
                                ? null
                                : TrickStateHelpers.FormatDenyReasonZh(t.DenyReason, effReq, t.CoinCost);
                            return new
                            {
                                instanceId = t.InstanceId,
                                ruleId = t.RuleId,
                                name = t.DisplayNameZh,
                                level = t.Level,
                                unlockedLevel = t.EffectiveUnlockedLevel,
                                minDrunkReq = effReq,
                                coinCost = t.CoinCost,
                                usable,
                                denyReason = denyText,
                                isSealed = t.IsSealed ? true : (bool?)null,
                                isFaceDown = t.IsFaceDown ? true : (bool?)null,
                                isPassive = t.IsPassive ? true : (bool?)null,
                                remainingTurns = t.IsPassive && (tableRequest || (watch && !t.IsFaceDown && t.AutoRemoveRemainTurn > 0))
                                    ? t.AutoRemoveRemainTurn : (int?)null,
                                rawDesc = t.RawDescZh
                            };
                        }).ToArray()
                    },
                    femme = new
                    {
                        drunk = snap.FemmeDrunk,
                        cap = snap.FemmeCap,
                        coins = -1,
                        tricks = Array.Empty<object>(),
                        statuses = new[] { $"fam_rule_gauge:{snap.FamRuleGauge}/3" }
                    },
                    activeRule = new
                    {
                        ruleId = snap.ActiveRule.RuleId,
                        name = ruleLabel,
                        proofMultiplier = proofMult,
                        coinMultiplier = Math.Max(1, (int)Math.Round(snap.CoinUsedMultiplier)),
                        rawDesc = combinedRuleDesc
                    },
                    remainingPool = snap.RemainingPool.Select(b => new
                    {
                        bottleId = b.BottleId,
                        label = b.LabelZh,
                        baseProof = b.BaseProof,
                        effectiveProof = Math.Clamp(b.BaseProof * proofMult, -99, 99),
                        isSpecial = b.IsSpecial
                    }).ToArray(),
                    rackPreview = snap.RackPreview != null && snap.RackPreview.Bottles.Count > 0
                        ? new
                        {
                            bottles = snap.RackPreview.Bottles.Select(b => new
                            {
                                bottleId = b.BottleId,
                                label = b.LabelZh,
                                baseProof = b.BaseProof,
                                effectiveProof = Math.Clamp(b.BaseProof * proofMult, -99, 99),
                                isSpecial = b.IsSpecial
                            }).ToArray(),
                            rerollCoinCost = snap.RackPreview.RerollCoinCost,
                            freeRerollsRemaining = snap.RackPreview.FreeRerollsRemaining,
                            rerollsUsedThisTurn = snap.RackPreview.RerollsUsedThisTurn,
                            projectedCoinReward = snap.RackPreview.ProjectedCoinReward,
                            canReroll = snap.RackPreview.CanReroll
                        }
                        : null,
                    ruleSuggestion = snap.RuleSuggestion != null
                        ? new
                        {
                            ruleId = snap.RuleSuggestion.PrimaryRule.RuleId,
                            name = FormatSuggestedRuleName(snap.RuleSuggestion),
                            proofMultiplier = Math.Max(
                                Math.Max(1, snap.RuleSuggestion.PrimaryRule.ProofMultiplier),
                                snap.RuleSuggestion.ComboRules?.Select(r => r.ProofMultiplier).DefaultIfEmpty(1).Max() ?? 1),
                            coinMultiplier = Math.Max(
                                Math.Max(1, snap.RuleSuggestion.PrimaryRule.CoinMultiplier),
                                snap.RuleSuggestion.ComboRules?.Select(r => r.CoinMultiplier).DefaultIfEmpty(1).Max() ?? 1),
                            rawDesc = FormatSuggestedRuleDesc(snap.RuleSuggestion),
                            changeCoinCost = snap.RuleSuggestion.ChangeCoinCost,
                            canChange = AutopilotGuardrails.CanRerollRule(snap),
                            changesUsedThisTurn = snap.RuleSuggestion.ChangesUsedThisTurn
                        }
                        : null,
                    exploration = snap.Exploration != null
                        ? new
                        {
                            isWinSearch = snap.Exploration.IsWinSearch,
                            remainingSearchCount = snap.Exploration.RemainingSearchCount,
                            maxSearchCount = snap.Exploration.MaxSearchCount,
                            gameLevel = snap.Exploration.GameLevel,
                            ownedKeyItems = snap.Exploration.OwnedKeyItems.Count > 0 ? snap.Exploration.OwnedKeyItems : null,
                            ownedUniqueSoulCount = snap.Exploration.OwnedUniqueSoulCount,
                            ownedCursedSoulCount = snap.Exploration.OwnedCursedSoulCount,
                            pendingNextRoundSoulCount = snap.Exploration.PendingNextRoundSoulCount,
                            barDrinkUsed = snap.Exploration.BarDrinkUsed,
                            famInRoom = snap.Exploration.FamInRoom ? true : (bool?)null,
                            oneNightCount = snap.Exploration.OneNightCount > 0 ? snap.Exploration.OneNightCount : (int?)null,
                            lustSoulUnlocked = snap.Exploration.LustSoulUnlocked ? true : (bool?)null,
                            seenPaintingCount = snap.Exploration.SeenPaintingCount > 0 ? snap.Exploration.SeenPaintingCount : (int?)null,
                            tripDeathArmed = snap.Exploration.TripDeathArmed ? true : (bool?)null,
                            isChallengeMode = snap.Exploration.IsChallengeMode ? true : (bool?)null,
                            activeUnfoundRabbitCount = snap.Exploration.ActiveUnfoundRabbitCount > 0 ? snap.Exploration.ActiveUnfoundRabbitCount : (int?)null,
                            advisories = snap.Exploration.AdvisoriesZh != null && snap.Exploration.AdvisoriesZh.Count > 0 ? snap.Exploration.AdvisoriesZh : null,
                            activeSoulChoice = snap.Exploration.ActiveSoulChoice != null
                                ? new
                                {
                                    soulKey = snap.Exploration.ActiveSoulChoice.SoulKey,
                                    spotId = snap.Exploration.ActiveSoulChoice.SpotId,
                                    name = snap.Exploration.ActiveSoulChoice.NameZh,
                                    category = snap.Exploration.ActiveSoulChoice.Category,
                                    coinCost = snap.Exploration.ActiveSoulChoice.EffectiveCoinCost,
                                    effect = snap.Exploration.ActiveSoulChoice.EffectDescZh,
                                    canAcquire = snap.Exploration.ActiveSoulChoice.CanAcquire,
                                    isCursed = snap.Exploration.ActiveSoulChoice.IsCursed ? true : (bool?)null,
                                    isKeySoul = snap.Exploration.ActiveSoulChoice.IsKeySoul ? true : (bool?)null,
                                    isSingleRound = snap.Exploration.ActiveSoulChoice.IsSingleRound ? true : (bool?)null,
                                    alreadyOwned = snap.Exploration.ActiveSoulChoice.AlreadyOwned ? true : (bool?)null,
                                    spot = snap.Exploration.ActiveSoulChoice.SpotLabelZh
                                }
                                : null,
                            radarEnabled = snap.Exploration.RadarEnabled,
                            radarTargets = snap.Exploration.RadarEnabled && snap.Exploration.RadarTargets != null
                                ? snap.Exploration.RadarTargets.Take(decision?.TableStage == "search" ? 64 : 8).Select(t => new
                                {
                                    spotId = t.SpotId,
                                    spot = t.SpotLabelZh,
                                    soulKey = t.SoulKey,
                                    soulName = t.SoulNameZh,
                                    category = t.Category,
                                    targetKind = t.TargetKind,
                                    hasMemo = t.HasMemo ? true : (bool?)null,
                                    coinCost = t.EffectiveCoinCost,
                                    effect = t.EffectDescZh,
                                    priority = t.PriorityScore,
                                    isCursed = t.IsCursed ? true : (bool?)null,
                                    isKeySoul = t.IsKeySoul ? true : (bool?)null,
                                    reason = t.RecommendReasonZh
                                }).ToArray()
                                : null
                        }
                        : null,
                    cups = FormatCups(snap),
                    turnUsedTricks = snap.TurnUsedTricks != null && snap.TurnUsedTricks.Count > 0 ? snap.TurnUsedTricks : null,
                    solverSeat = snap.SolverSeat,
                    solverBaselineWinProb = snap.SolverBaselineWinProb,
                    solverTopK = snap.SolverTopK,
                    endingPlan = snap.EndingPlan != null
                        ? new
                        {
                            requestedTarget = snap.EndingPlan.RequestedTarget,
                            resolvedEndingKey = snap.EndingPlan.ResolvedEndingKey,
                            resolvedEndingNameZh = snap.EndingPlan.ResolvedEndingNameZh,
                            alreadyAchieved = snap.EndingPlan.AlreadyAchieved ? true : (bool?)null,
                            routeBlocked = snap.EndingPlan.RouteBlocked ? true : (bool?)null,
                            objective = snap.EndingPlan.ObjectiveProtocolId,
                            stageSummaryZh = snap.EndingPlan.StageSummaryZh,
                            nextActionZh = snap.EndingPlan.NextActionZh,
                            preferredDialogueChoiceZh = snap.EndingPlan.PreferredDialogueChoiceZh,
                            prioritySpotId = snap.EndingPlan.PrioritySpotId,
                            prioritySoulKey = snap.EndingPlan.PrioritySoulKey,
                            guardrails = snap.EndingPlan.SafeGuardrailsZh.Count > 0 ? snap.EndingPlan.SafeGuardrailsZh : null
                        }
                        : null,
                    autopilotStatus = tickOut.Status.ToProtocolId(),
                    autopilotDetailZh = tickOut.DetailZh,
                    activeRescueToken,
                    uiFocus = FormatUiFocusDto(snap.UiFocus)
                }, ct);
            }

            // Never use a previous or debounced snapshot for a table request.
            // The forced state and request share one queued frame and sequence.
            if (decision is { TableStage: not null } req)
            {
                await SendJsonAsync(ws, new {
                    type = "decision_request", actor = "player", req.TurnToken, req.RequestId, stateSeq = _seq,
                    stage = req.TableStage, req.Phase, req.Round, req.Turn, req.CupOrderEpoch, req.Discard,
                    req.FallbackActionId, deadlineMs = req.TimeoutMs,
                    legalActions = req.LegalActions.Select(o => new { o.ActionId }).ToArray()
                }, ct);
            }

            // Emit compact live Top-3 solver advice telegraph ONLY once the board has stayed stable for >=600ms
            // Covers: trick_and_drink (选杯/用卡), bottle_rack_setup (选酒架), femme_rule_reveal (梵诡更改),
            // and bar_exploration (零剧透灵魂弹窗 + 可选探索雷达)
            bool hasDiscardAdvice =
                snap.InMatch &&
                snap.IsDiscardMode &&
                snap.SolverTopK != null &&
                snap.SolverTopK.Count > 0;
            bool hasTrickAdvice =
                !hasDiscardAdvice &&
                snap.InMatch &&
                snap.Phase == "trick_and_drink" &&
                snap.CurrentActor == "player" &&
                snap.CupPosteriors.Count(c => !c.Consumed) >= 2 &&
                snap.SolverTopK != null &&
                snap.SolverTopK.Count > 0;
            bool hasRackAdvice =
                snap.InMatch &&
                snap.Phase == "bottle_rack_setup" &&
                snap.RackPreview != null &&
                snap.RackPreview.Bottles.Count > 0 &&
                snap.SolverTopK != null &&
                snap.SolverTopK.Count > 0;
            bool hasRuleSuggestAdvice =
                snap.InMatch &&
                snap.Phase == "femme_rule_reveal" &&
                snap.RuleSuggestion != null &&
                snap.SolverTopK != null &&
                snap.SolverTopK.Count > 0;
            // Native L0 emits the recommendation from the dispatch frame. The
            // 600 ms advice debounce can outlive the entire purchase dialog.
            bool hasSoulChoiceAdvice =
                _nativeMode != NativeMode.Autopilot &&
                snap.Phase == "bar_exploration" &&
                snap.Exploration?.ActiveSoulChoice != null &&
                snap.SolverTopK != null &&
                snap.SolverTopK.Count > 0;
            bool hasRadarRabbits =
                snap.Exploration?.RadarTargets?.Any(t => string.Equals(t.TargetKind, "rabbit", StringComparison.OrdinalIgnoreCase)) == true;
            bool hasSearchRadarAdvice =
                snap.Phase == "bar_exploration" &&
                snap.Exploration != null &&
                snap.Exploration.ActiveSoulChoice == null &&
                snap.Exploration.RadarEnabled &&
                snap.Exploration.RadarTargets != null &&
                snap.Exploration.RadarTargets.Count > 0 &&
                (snap.Exploration.RemainingSearchCount > 0 || hasRadarRabbits);
            bool hasExplorationAdvisory =
                snap.Phase == "bar_exploration" &&
                snap.Exploration != null &&
                snap.Exploration.ActiveSoulChoice == null &&
                !hasSearchRadarAdvice &&
                snap.Exploration.AdvisoriesZh != null &&
                snap.Exploration.AdvisoriesZh.Count > 0;

            if (!snap.PlayerBusted &&
                !snap.FemmeBusted &&
                !snap.WaitingRevealAnimation &&
                (hasDiscardAdvice || hasTrickAdvice || hasRackAdvice || hasRuleSuggestAdvice || hasSoulChoiceAdvice || hasSearchRadarAdvice || hasExplorationAdvisory))
            {
                string adviceKey = (hasDiscardAdvice
                    ? $"X|{snap.Round}|{snap.Turn}|{snap.PlayerHandLimit}|{snap.DiscardRequiredCount}|{snap.DiscardSelectedCount}|{tricksStateSig}"
                    : hasTrickAdvice
                        ? $"T|{snap.Round}|{snap.Turn}|{snap.CupOrderEpoch}|{knownSig}|{usedTricksSig}|{tricksStateSig}|{snap.PlayerActedThisTray}|{snap.FemmeActedThisTray}|{ruleLabel}|{snap.TrickTaxCoinCost}|{snap.PlayerHandLimit}"
                        : hasRackAdvice
                            ? $"R|{snap.Round}|{snap.Turn}|{rackSig}|{ruleLabel}|{snap.PlayerCoins}|{snap.PlayerDrunk}/{snap.PlayerCap}|{snap.FemmeDrunk}/{snap.FemmeCap}"
                            : hasRuleSuggestAdvice
                                ? $"F|{snap.Round}|{snap.Turn}|{ruleSugSig}|{snap.PlayerCoins}|{snap.PlayerDrunk}/{snap.PlayerCap}|{snap.FemmeDrunk}/{snap.FemmeCap}"
                                : hasSoulChoiceAdvice
                                    ? $"S|{snap.Round}|{snap.Exploration!.ActiveSoulChoice!.SoulKey}|{snap.Exploration.ActiveSoulChoice.EffectiveCoinCost}|{snap.PlayerCoins}|{snap.Exploration.RemainingSearchCount}|{snap.Exploration.OwnedCursedSoulCount}"
                                    : hasSearchRadarAdvice
                                        ? $"D|{snap.Round}|{snap.Exploration!.RemainingSearchCount}|{snap.PlayerCoins}|{string.Join(",", snap.Exploration.RadarTargets!.Take(4).Select(t => $"{t.TargetKind}:{t.SpotId}:{t.SoulKey}"))}|{snap.Exploration.AdvisoriesZh?.Count ?? 0}"
                                        : $"E|{snap.Round}|{snap.Exploration!.IsWinSearch}|{snap.Exploration.BarDrinkUsed}|{snap.Exploration.FamInRoom}|{snap.Exploration.OneNightCount}|{snap.Exploration.OwnedCursedSoulCount}|{string.Join("|", snap.Exploration.AdvisoriesZh!)}")
                    + (string.IsNullOrEmpty(planSig) ? string.Empty : $"|P:{planSig}");

                if (adviceKey != _lastAdviceKey)
                {
                    if (adviceKey != _pendingAdviceKey)
                    {
                        _pendingAdviceKey = adviceKey;
                        _pendingAdviceSinceUtc = DateTime.UtcNow;
                    }
                    else if ((DateTime.UtcNow - _pendingAdviceSinceUtc).TotalMilliseconds >= 600)
                    {
                        _lastAdviceKey = adviceKey;
                        _pendingAdviceKey = string.Empty;

                        string adviceSummary;
                        bool highRisk;
                        if (hasDiscardAdvice)
                        {
                            highRisk = true;
                            string rewardPart = snap.DiscardRewardCoinsPerCard > 0
                                ? $"｜弃牌奖币+{snap.DiscardRewardCoinsPerCard}/张"
                                : string.Empty;
                            adviceSummary =
                                $"弃牌参谋(手牌{snap.PlayerTricks.Count}/{snap.PlayerHandLimit},需弃{snap.DiscardRequiredCount}张,已选{snap.DiscardSelectedCount}张{rewardPart})｜建议:{FormatAdviceList(snap.SolverTopK!, snap.PlayerTricks)}";
                        }
                        else if (hasTrickAdvice)
                        {
                            string poolBrief = FormatPoolBrief(snap.RemainingPool, proofMult);
                            string usedBrief = snap.TurnUsedTricks != null && snap.TurnUsedTricks.Count > 0
                                ? $"｜本手已用:{string.Join("；", snap.TurnUsedTricks)}"
                                : string.Empty;
                            string cupBrief = FormatCupBrief(snap.CupPosteriors, snap.SlotLabels, snap.CupMultipliers);
                            string handBrief = FormatHandBrief(snap.PlayerTricks, snap.PlayerCap, snap.RequiredAlcoholAddition, snap.RequiredAlcoholMultiplier, snap.SoulRequiredAlcoholOffset);
                            string restrictBrief = snap.ActiveRestrictions != null && snap.ActiveRestrictions.Count > 0
                                ? $"｜生效:{string.Join("、", snap.ActiveRestrictions)}"
                                : string.Empty;
                            highRisk = snap.CupPosteriors.Any(c => !c.Consumed && c.BustProbIfSelfDrinks >= 0.5);
                            adviceSummary =
                                $"参谋算账(你{snap.PlayerDrunk}/{snap.PlayerCap},币{snap.PlayerCoins} vs 梵{snap.FemmeDrunk}/{snap.FemmeCap},{ruleLabel}{(combinedRuleDesc != null ? $":{combinedRuleDesc}" : string.Empty)})｜{poolBrief}{usedBrief}｜{cupBrief}{handBrief}{restrictBrief}｜Top-3:{FormatAdviceList(snap.SolverTopK!, snap.PlayerTricks)}";
                        }
                        else if (hasRackAdvice)
                        {
                            BottleRackPreview rk = snap.RackPreview!;
                            string bottlesBrief = string.Join("、", rk.Bottles.Select(b =>
                            {
                                int eff = Math.Clamp(b.BaseProof * proofMult, -99, 99);
                                return $"{b.LabelZh}({eff:+#;-#;0}°{(b.IsSpecial ? ",特酒" : string.Empty)})";
                            }));
                            string costBrief = rk.RerollCoinCost == 0
                                ? (rk.FreeRerollsRemaining > 0 ? $"0币(免费更改剩{rk.FreeRerollsRemaining}次)" : "0币(免费)")
                                : $"{rk.RerollCoinCost}币";
                            string rewardBrief = rk.ProjectedCoinReward > 0 ? $"｜奖币≈{rk.ProjectedCoinReward}" : string.Empty;
                            highRisk = snap.SolverTopK![0].ActionId == "rack:reroll" ||
                                       snap.SolverTopK.Any(c => c.ActionId == "rack:confirm" && c.ImmediateBustProb >= 0.5);
                            adviceSummary =
                                $"选酒架参谋(你{snap.PlayerDrunk}/{snap.PlayerCap},币{snap.PlayerCoins} vs 梵{snap.FemmeDrunk}/{snap.FemmeCap},{ruleLabel})｜候选:[{bottlesBrief}]｜更改费:{costBrief}{rewardBrief}｜建议:{FormatAdviceList(snap.SolverTopK!, snap.PlayerTricks)}";
                        }
                        else if (hasRuleSuggestAdvice)
                        {
                            FemmeRuleSuggestionPreview rs = snap.RuleSuggestion!;
                            string sugName = FormatSuggestedRuleName(rs);
                            string? sugDesc = FormatSuggestedRuleDesc(rs);
                            string costBrief = rs.ChangeCoinCost < 0 ? "未知" : $"{rs.ChangeCoinCost}币";
                            if (!AutopilotGuardrails.CanRerollRule(snap)) costBrief += "(不可更改)";
                            string handBrief = FormatHandBrief(snap.PlayerTricks, snap.PlayerCap, snap.RequiredAlcoholAddition, snap.RequiredAlcoholMultiplier, snap.SoulRequiredAlcoholOffset);
                            highRisk = true;
                            adviceSummary =
                                $"梵诡更改参谋(你{snap.PlayerDrunk}/{snap.PlayerCap},币{snap.PlayerCoins} vs 梵{snap.FemmeDrunk}/{snap.FemmeCap})｜提议:「{sugName}」{(sugDesc != null ? $"({sugDesc})" : string.Empty)}｜更改费:{costBrief}{handBrief}｜建议:{FormatAdviceList(snap.SolverTopK!, snap.PlayerTricks)}";
                        }
                        else if (hasSoulChoiceAdvice)
                        {
                            highRisk = true;
                            adviceSummary = FormatSoulAdvice(snap);
                        }
                        else if (hasSearchRadarAdvice)
                        {
                            BarExplorationSnapshot exp = snap.Exploration!;
                            string topSpots = string.Join("；", exp.RadarTargets!.Take(4).Select((t, idx) =>
                                $"{idx + 1}.{t.SpotLabelZh}→「{t.SoulNameZh}」({(t.EffectiveCoinCost <= 0 ? "免费" : $"{t.EffectiveCoinCost}币")},{t.RecommendReasonZh})"));
                            string advPart = exp.AdvisoriesZh != null && exp.AdvisoriesZh.Count > 0
                                ? $"｜提醒:{string.Join("；", exp.AdvisoriesZh.Take(2))}"
                                : string.Empty;
                            highRisk = exp.AdvisoriesZh?.Any(a => a.StartsWith("⚠️", StringComparison.Ordinal) || a.StartsWith("★", StringComparison.Ordinal)) == true;
                            adviceSummary =
                                $"探索雷达(币{snap.PlayerCoins},探索剩{exp.RemainingSearchCount}/{exp.MaxSearchCount},Lv.{exp.GameLevel})｜优先点位:{topSpots}{advPart}";
                        }
                        else
                        {
                            BarExplorationSnapshot exp = snap.Exploration!;
                            highRisk = exp.AdvisoriesZh!.Any(a => a.StartsWith("⚠️", StringComparison.Ordinal) || a.StartsWith("★", StringComparison.Ordinal));
                            string advText = string.Join("；", exp.AdvisoriesZh!.Take(3));
                            adviceSummary =
                                $"酒吧探索提醒(币{snap.PlayerCoins},探索剩{exp.RemainingSearchCount}/{exp.MaxSearchCount},Lv.{exp.GameLevel})｜{advText}";
                        }

                        if (snap.EndingPlan is { IsActive: true } activePlan && (hasTrickAdvice || hasRackAdvice || hasRuleSuggestAdvice))
                        {
                            adviceSummary = $"[目标:{activePlan.ResolvedEndingKey} {activePlan.ResolvedEndingNameZh}/{activePlan.Objective.ToLabelZh()}] {adviceSummary}";
                        }

                        await SendJsonAsync(ws, new
                        {
                            type = "event",
                            kind = "turn_advice",
                            round = snap.Round,
                            turn = snap.Turn,
                            actor = "player",
                            summaryZh = adviceSummary,
                            highPriority = highRisk
                        }, ct);
                    }
                }
            }
            else if (snap.Phase != "trick_and_drink" && snap.Phase != "bottle_rack_setup" && snap.Phase != "femme_rule_reveal" && snap.Phase != "bar_exploration")
            {
                _lastAdviceKey = string.Empty;
                _pendingAdviceKey = string.Empty;
            }

            if (prev == null) return;

            bool roundChanged = snap.Round != prev.Round || snap.GameLevel != prev.GameLevel;
            if ((!prev.InMatch && snap.InMatch) || (snap.InMatch && roundChanged))
            {
                await SendEventAsync(ws, "match_started", snap, $"新轮开局 Lv.{snap.GameLevel} 第{snap.Round}轮（你 {snap.PlayerDrunk}/{snap.PlayerCap}，梵 {snap.FemmeDrunk}/{snap.FemmeCap}）", false, ct);
                return;
            }
            if (snap.InMatch && prev.ActiveRule.RuleId != snap.ActiveRule.RuleId && snap.ActiveRule.RuleId != "none")
            {
                string extra = snap.TrickTaxCoinCost > 0 ? $"，诡计税{snap.TrickTaxCoinCost}币/张" : "";
                string descPart = combinedRuleDesc != null ? $"：{combinedRuleDesc}" : "";
                await SendEventAsync(ws, "rule_changed", snap, $"梵诡发动：{ruleLabel}（度数×{proofMult}{extra}{descPart}）", true, ct);
            }

            bool isCoolOff = snap.PlayerCap < prev.PlayerCap && snap.PlayerDrunk < prev.PlayerDrunk;
            bool isPostBustReset = !isCoolOff && (prev.PlayerBusted || prev.FemmeBusted ||
                (snap.PlayerDrunk == 0 && prev.PlayerDrunk >= 5 && snap.FemmeDrunk <= prev.FemmeDrunk && snap.PlayerCap == prev.PlayerCap));

            if (snap.InMatch && !isPostBustReset)
            {
                if (isCoolOff)
                {
                    await SendEventAsync(ws, "trick_used", snap, $"你发动「冷静」：醉酒度 {prev.PlayerDrunk}->{snap.PlayerDrunk}（-{prev.PlayerDrunk - snap.PlayerDrunk}），上限永久 {prev.PlayerCap}->{snap.PlayerCap}（-{prev.PlayerCap - snap.PlayerCap}）", false, ct);
                }
                else if (snap.PlayerDrunk != prev.PlayerDrunk || snap.FemmeDrunk != prev.FemmeDrunk)
                {
                    int dp = snap.PlayerDrunk - prev.PlayerDrunk;
                    int df = snap.FemmeDrunk - prev.FemmeDrunk;
                    string summary = $"饮酒结算：你 {prev.PlayerDrunk}->{snap.PlayerDrunk}/{snap.PlayerCap} ({dp:+#;-#;0})，梵 {prev.FemmeDrunk}->{snap.FemmeDrunk}/{snap.FemmeCap} ({df:+#;-#;0})";
                    await SendEventAsync(ws, "cup_drunk", snap, summary, snap.PlayerBusted || snap.FemmeBusted, ct);
                }
            }
            // Watch waits for the same confirmation as state.transition. The
            // farm solver's historical edge events retain their original timing.
            bool ended = watch ? bust != null && bust != WatchBust(prev) :
                (!prev.PlayerBusted && snap.PlayerBusted) || (!prev.FemmeBusted && snap.FemmeBusted);
            if (snap.InMatch && ended)
            {
                string? winner = snap.FemmeBusted && !snap.PlayerBusted ? "player" : snap.PlayerBusted && !snap.FemmeBusted ? "femme" : null;
                string? loser = snap.PlayerBusted && !snap.FemmeBusted ? "player" : snap.FemmeBusted && !snap.PlayerBusted ? "femme" : null;
                string verdict = winner == "player" ? "梵·醺儿喝吐了，本轮你胜出！" : winner == "femme" ? "你喝爆了，本轮落败。" : "双方同时喝爆，平局！";
                await SendJsonAsync(ws, new
                {
                    type = "event",
                    kind = "round_ended",
                    round = snap.Round,
                    turn = snap.Turn,
                    winner,
                    loser,
                    summaryZh = verdict,
                    highPriority = true
                }, ct);
            }
        }

        public static string FormatHandBrief(
            IReadOnlyList<TrickCardInstance> tricks,
            int playerCap,
            int reqAdd,
            float reqMult,
            int soulOffset)
        {
            if (tricks.Count == 0) return string.Empty;
            // Fold identical cards (same name + status + desc) into compact count notation (e.g. 查验 Lv.1×3(验1杯酒种))
            var orderedKeys = new List<string>(tricks.Count);
            var groups = new Dictionary<string, (string Head, string Tail, int Count)>(StringComparer.Ordinal);
            foreach (TrickCardInstance t in tricks)
            {
                string head;
                string tail;
                if (t.IsPassive)
                {
                    head = t.DisplayNameZh;
                    tail = $"[{t.RawDescZh}]";
                }
                else if (t.IsFaceDown)
                {
                    head = "背面卡";
                    tail = t.IsSealed ? "(已封印)" : "(障眼洗牌)";
                }
                else if (t.DenyReason == TrickUseDenyReason.None)
                {
                    head = t.DisplayNameZh;
                    tail = $"({t.RawDescZh})";
                }
                else
                {
                    int effReq = t.GetEffectiveMinDrunkReq(playerCap, reqAdd, reqMult, soulOffset);
                    string why = TrickStateHelpers.FormatDenyReasonZh(t.DenyReason, effReq, t.CoinCost);
                    head = t.DisplayNameZh;
                    tail = $"[不可用:{why}]";
                }

                string key = $"{head}|{tail}";
                if (groups.TryGetValue(key, out var existing))
                {
                    groups[key] = (existing.Head, existing.Tail, existing.Count + 1);
                }
                else
                {
                    orderedKeys.Add(key);
                    groups[key] = (head, tail, 1);
                }
            }

            var items = new List<string>(orderedKeys.Count);
            foreach (string key in orderedKeys)
            {
                var g = groups[key];
                items.Add(g.Count > 1 ? $"{g.Head}×{g.Count}{g.Tail}" : $"{g.Head}{g.Tail}");
            }
            return $"｜手牌:{string.Join("；", items)}";
        }

        private static string FormatSuggestedRuleName(FemmeRuleSuggestionPreview rs)
        {
            if (rs.ComboRules == null || rs.ComboRules.Count == 0) return rs.PrimaryRule.DisplayNameZh;
            return $"{rs.PrimaryRule.DisplayNameZh}+{string.Join("+", rs.ComboRules.Select(r => r.DisplayNameZh))}";
        }

        private static string? FormatSuggestedRuleDesc(FemmeRuleSuggestionPreview rs)
        {
            var descs = new List<string>();
            string p = !string.IsNullOrWhiteSpace(rs.PrimaryRule.RawDescZh)
                ? rs.PrimaryRule.RawDescZh
                : GameCatalog.FormatFemmeRuleDescZh(rs.PrimaryRule.RuleId);
            if (!string.IsNullOrEmpty(p)) descs.Add(p);
            if (rs.ComboRules != null)
            {
                foreach (ActiveFemmeRule cr in rs.ComboRules)
                {
                    string c = !string.IsNullOrWhiteSpace(cr.RawDescZh)
                        ? cr.RawDescZh
                        : GameCatalog.FormatFemmeRuleDescZh(cr.RuleId);
                    if (!string.IsNullOrEmpty(c)) descs.Add(c);
                }
            }
            return descs.Count > 0 ? string.Join("；", descs) : null;
        }

        private static string FormatSoulAdvice(LiveSnapshot snap)
        {
            BarExplorationSnapshot exp = snap.Exploration!;
            SoulChoicePreview sc = exp.ActiveSoulChoice!;
            string costBrief = sc.EffectiveCoinCost <= 0 ? "免费(0币)" : $"{sc.EffectiveCoinCost}币";
            string spotPart = !string.IsNullOrEmpty(sc.SpotLabelZh) ? $"@{sc.SpotLabelZh}" : string.Empty;
            return
                $"灵魂选择参谋(币{snap.PlayerCoins},探索剩{exp.RemainingSearchCount}/{exp.MaxSearchCount})｜目标:「{sc.NameZh}」{spotPart}({sc.EffectDescZh})｜花费:{costBrief}｜建议:{FormatAdviceList(snap.SolverTopK!, snap.PlayerTricks)}";
        }

        // The queue preserves action frames even when it drops ordinary telemetry.
        // Both messages use the same immutable pre-click snapshot, never _prev.
        internal static IEnumerable<object> NativeActionEvents(LiveSnapshot snap, SupervisorTickOutput tick)
        {
            if (string.IsNullOrEmpty(tick.ExecutedKeySummary)) yield break;
            if (tick.SoulDispatch is { } sent && snap.Exploration?.ActiveSoulChoice is { } sc &&
                snap.SolverTopK is { Count: > 0 } ranked)
            {
                var soulDecision = new
                {
                    soulKey = sc.SoulKey, spot = sc.SpotId, requestId = snap.UiFocus?.DialogueRequestId,
                    coinsBefore = snap.PlayerCoins, cost = sc.EffectiveCoinCost, solverActionId = ranked[0].ActionId,
                    actionId = sent.ActionId, buttonSide = sent.Side
                };
                yield return new
                {
                    type = "event", kind = "turn_advice", round = snap.Round, turn = snap.Turn, actor = "player",
                    summaryZh = tick.TableDispatch is { Source: "H3", Stage: "soul" }
                        ? $"H3 {sc.NameZh} · {(sent.ActionId == "soul:acquire" ? "获取" : "放弃")}"
                        : FormatSoulAdvice(snap), highPriority = true, soulDecision
                };
                yield return new
                {
                    type = "event", kind = "l0_action", round = snap.Round, turn = snap.Turn,
                    summaryZh = tick.ExecutedKeySummary, highPriority = false, soulDecision, tableDecision = tick.TableDispatch
                };
                yield break;
            }
            yield return new
            {
                type = "event", kind = "l0_action", round = snap.Round, turn = snap.Turn,
                summaryZh = tick.ExecutedKeySummary, highPriority = false, tableDecision = tick.TableDispatch
            };
        }

        private static string FormatAdviceList(IReadOnlyList<SolverAdviceItem> topK, IReadOnlyList<TrickCardInstance> handTricks)
        {
            return string.Join("；", topK.Take(3).Select(c =>
            {
                if (c.ActionId.StartsWith("soul:", StringComparison.Ordinal))
                {
                    return $"#{c.Rank} {c.LabelZh}[推荐度{Math.Round(c.WinProb * 100)}%,{c.ReasonZh}]";
                }
                if (c.ActionId.StartsWith("rack:", StringComparison.Ordinal) || c.ActionId.StartsWith("rule:", StringComparison.Ordinal))
                {
                    return $"#{c.Rank} {c.LabelZh}[胜率{Math.Round(c.WinProb * 100)}%,{c.ReasonZh}]";
                }
                if (c.ActionId.StartsWith("trick:", StringComparison.Ordinal))
                {
                    string effect = ResolveExactTrickDesc(c.ActionId, handTricks);
                    string label = string.IsNullOrEmpty(effect) ? c.LabelZh : $"{c.LabelZh}({effect})";
                    return $"#{c.Rank} {label}[胜率{Math.Round(c.WinProb * 100)}%]";
                }
                return $"#{c.Rank} {c.LabelZh}[胜率{Math.Round(c.WinProb * 100)}%,当杯爆率{Math.Round(c.ImmediateBustProb * 100)}%]";
            }));
        }

        private static string ResolveExactTrickDesc(string actionId, IReadOnlyList<TrickCardInstance> handTricks)
        {
            // ActionId format: trick:<ruleId>#<instanceId>[@cup_<slot>]
            int hashIdx = actionId.IndexOf('#');
            if (hashIdx > 6)
            {
                int atIdx = actionId.IndexOf('@', hashIdx);
                string instId = atIdx > hashIdx ? actionId.Substring(hashIdx + 1, atIdx - hashIdx - 1) : actionId.Substring(hashIdx + 1);
                TrickCardInstance? matched = handTricks.FirstOrDefault(t => string.Equals(t.InstanceId, instId, StringComparison.Ordinal));
                if (matched != null && !string.IsNullOrWhiteSpace(matched.RawDescZh))
                {
                    return matched.RawDescZh;
                }
                string ruleId = actionId.Substring(6, hashIdx - 6);
                return GameCatalog.FormatEffectDescZh(ruleId, 1);
            }
            return string.Empty;
        }

        private static string ResolveSlotLabel(int slotIndex, IReadOnlyDictionary<int, string>? slotLabels)
        {
            if (slotLabels != null && slotLabels.TryGetValue(slotIndex, out string? name) && !string.IsNullOrWhiteSpace(name))
            {
                return name;
            }
            return slotIndex switch { 0 => "左杯", 1 => "中杯", 2 => "右杯", _ => $"第{slotIndex + 1}杯" };
        }

        private static string FormatPoolBrief(IReadOnlyList<BottleSpec> pool, int proofMult)
        {
            if (pool.Count == 0) return "酒池:空";
            string vals = string.Join(",", pool.OrderBy(b => b.BaseProof).Select(b => $"{Math.Clamp(b.BaseProof * proofMult, -99, 99)}°"));
            return $"酒池:[{vals}]";
        }

        private static string FormatDiscreteDist(IReadOnlyDictionary<int, double> dist)
        {
            return string.Join("/", dist.OrderBy(kv => kv.Key).Select(kv => $"{kv.Key}°占{Math.Round(kv.Value * 100)}%"));
        }

        public static string FormatCupBrief(
            IReadOnlyList<CupPosterior> cups,
            IReadOnlyDictionary<int, string>? slotLabels,
            IReadOnlyDictionary<int, int>? cupMultipliers)
        {
            var active = cups.Where(c => !c.Consumed).ToList();
            if (active.Count == 0) return "无余杯";
            bool anyCupMult = cupMultipliers != null && active.Any(c => cupMultipliers.TryGetValue(c.SlotIndex, out int m) && m > 1);
            bool allSymmetricUnknown = !anyCupMult && active.All(c => !c.KnownEffectiveProof.HasValue) &&
                active.Select(c => FormatDiscreteDist(c.ProofDistribution)).Distinct().Count() == 1;
            if (allSymmetricUnknown)
            {
                var first = active[0];
                string names = string.Join("/", active.Select(c => ResolveSlotLabel(c.SlotIndex, slotLabels)));
                return $"{names}均未明(每杯 {FormatDiscreteDist(first.ProofDistribution)},你爆率{Math.Round(first.BustProbIfSelfDrinks * 100)}%,梵爆率{Math.Round(first.BustProbIfOppDrinks * 100)}%)";
            }
            bool allUniformDeduced = !anyCupMult &&
                active.All(c => c.KnownEffectiveProof.HasValue && c.KnowledgeSource == CupKnowledgeSource.Deduced) &&
                active.Select(c => c.KnownEffectiveProof!.Value).Distinct().Count() == 1;
            if (allUniformDeduced)
            {
                var first = active[0];
                string names = string.Join("/", active.Select(c => ResolveSlotLabel(c.SlotIndex, slotLabels)));
                return $"{names}均未翻(酒池全为{first.KnownEffectiveProof!.Value}°直接推明,你爆率{Math.Round(first.BustProbIfSelfDrinks * 100)}%,梵爆率{Math.Round(first.BustProbIfOppDrinks * 100)}%)";
            }
            return string.Join("｜", active.Select(c =>
            {
                string pos = ResolveSlotLabel(c.SlotIndex, slotLabels);
                int mult = cupMultipliers != null && cupMultipliers.TryGetValue(c.SlotIndex, out int m) ? m : 1;
                string multTag = mult > 1 ? $"[祝福×{mult}]" : "";
                if (c.KnownEffectiveProof.HasValue)
                {
                    string srcTag = c.KnowledgeSource switch
                    {
                        CupKnowledgeSource.Revealed => "已验明",
                        CupKnowledgeSource.Deduced => "推明,未翻",
                        _ => "已明"
                    };
                    return $"{pos}{multTag}={c.KnownEffectiveProof.Value}°({srcTag})";
                }
                return $"{pos}{multTag}=?({FormatDiscreteDist(c.ProofDistribution)},爆{Math.Round(c.BustProbIfSelfDrinks * 100)}%)";
            }));
        }

        private static int? PlayerDrinkId(LiveSnapshot snap, CupPosterior cup)
        {
            // A hidden first pick in Double Fist also has Consumed=true. Only an
            // actual reveal (including a public drink) authorizes a slot identity.
            if (cup.KnowledgeSource != CupKnowledgeSource.Revealed ||
                snap.SolverTable is not { } table || table.CupOrderEpoch != snap.CupOrderEpoch) return null;
            var slot = table.Cups.FirstOrDefault(c => c.SlotIndex == cup.SlotIndex);
            return slot?.DrinkId is > 0 && slot.Consumed == cup.Consumed &&
                slot.GetKnownBaseProofFor(Seat.Player, snap.CupOrderEpoch).HasValue ? slot.DrinkId : null;
        }

        internal static object[] FormatCups(LiveSnapshot snap) =>
            snap.CupPosteriors.Select(cp =>
            {
                int cupMult = snap.CupMultipliers != null && snap.CupMultipliers.TryGetValue(cp.SlotIndex, out int m) ? m : 1;
                return new
                {
                    slot = cp.SlotIndex,
                    label = ResolveSlotLabel(cp.SlotIndex, snap.SlotLabels),
                    consumed = cp.Consumed,
                    drinkId = PlayerDrinkId(snap, cp),
                    knownEffectiveProof = cp.KnownEffectiveProof,
                    knowledgeSource = cp.KnowledgeSource.ToProtocolId(),
                    expectedProof = cp.ExpectedEffectiveProof,
                    playerBustProb = cp.BustProbIfSelfDrinks,
                    femmeBustProb = cp.BustProbIfOppDrinks,
                    cupMultiplier = cupMult > 1 ? cupMult : (int?)null,
                    proofDistribution = cp.ProofDistribution.ToDictionary(
                        kv => kv.Key.ToString(),
                        kv => Math.Round(kv.Value, 4))
                };
            }).ToArray();

        private static object? FormatUiFocusDto(UiFocusTelemetry? uf)
        {
            if (uf == null) return null;
            return new
            {
                actorSelectionEnabled = uf.ActorSelectionEnabled,
                selectedCupSlot = uf.SelectedCupSlot,
                selectedActorClass = uf.SelectedActorClass,
                activeWidgetClass = uf.ActiveWidgetClass,
                activeSubWidgetClass = uf.ActiveSubWidgetClass,
                activeInputContext = uf.ActiveInputContext,
                waitingInputCooldown = uf.WaitingInputCooldown ? true : (bool?)null,
                focusedButtonText = uf.FocusedButtonText,
                focusedChoiceIndex = uf.FocusedChoiceIndex,
                choiceCount = uf.ChoiceCount > 0 ? uf.ChoiceCount : (int?)null,
                choiceTexts = uf.ChoiceTexts,
                handChoiceSide = uf.HandChoiceSide,
                dialogueVisible = uf.DialogueVisible ? true : (bool?)null,
                dialogueWaitingForNext = uf.DialogueWaitingForNext ? true : (bool?)null,
                dialogueRequestId = uf.DialogueVisible ? uf.DialogueRequestId : (int?)null,
                dialogueText = uf.DialogueText,
                isSettingConfirmModalOpen = uf.IsSettingConfirmModalOpen ? true : (bool?)null,
                isGameMenuOpen = uf.IsGameMenuOpen ? true : (bool?)null,
                isDangerSaveResetModal = uf.IsDangerSaveResetModal ? true : (bool?)null,
                isDifficultySelectOpen = uf.IsDifficultySelectOpen ? true : (bool?)null
            };
        }

        private async Task SendEventAsync(ClientWebSocket ws, string kind, LiveSnapshot snap, string summaryZh, bool highPriority, CancellationToken ct)
        {
            await SendJsonAsync(ws, new
            {
                type = "event",
                kind,
                round = snap.Round,
                turn = snap.Turn,
                summaryZh,
                highPriority
            }, ct);
        }

        private static AutopilotRuntimeConfig ReadStageConfig(JsonElement root, AutopilotRuntimeConfig cfg)
        {
            bool Flag(string key, bool previous) => root.TryGetProperty(key, out var v)
                ? v.ValueKind == JsonValueKind.True : previous;
            return cfg with
            {
                AllowModelSpeak = Flag("allowModelSpeak", cfg.AllowModelSpeak),
                AllowModelAct = Flag("allowModelAct", cfg.AllowModelAct),
                FemmeEnabled = Flag("femmeEnabled", cfg.FemmeEnabled),
                SayCooldownMs = root.TryGetProperty("sayCooldownSec", out var sec) && sec.ValueKind == JsonValueKind.Number
                    ? (int)Math.Clamp(sec.GetDouble() * 1000, 0, 120000) : cfg.SayCooldownMs,
                DecisionHardDeadlineMs = root.TryGetProperty("decisionHardDeadlineMs", out var ms) &&
                    ms.ValueKind == JsonValueKind.Number && ms.TryGetInt32(out int n) ? Math.Clamp(n, 1500, 30000)
                    : cfg.DecisionHardDeadlineMs
            };
        }

        private void ReceiveSubtitle(Link link, JsonElement root)
        {
            if (SubtitleRequest.Read(root) is not { } line) return;
            lock (_supervisorLock)
            {
                if (_wsConnected && _link == link && link.Subtitles != null)
                    link.Subtitles.Enqueue(line, _supervisor.Config, Environment.TickCount64);
                else link.Post(new { type = "say_ack", requestId = line.RequestId, status = "unavailable" });
            }
        }

        private async Task ReceiveLoopAsync(ClientWebSocket ws, CancellationTokenSource linkedCts, Link link, bool reconnect)
        {
            var buf = new byte[8192];
            try
            {
                while (!linkedCts.IsCancellationRequested && ws.State == WebSocketState.Open)
                {
                    using var ms = new MemoryStream();
                    WebSocketReceiveResult res;
                    do
                    {
                        res = await ws.ReceiveAsync(buf, linkedCts.Token);
                        if (res.MessageType == WebSocketMessageType.Close)
                        {
                            linkedCts.Cancel();
                            return;
                        }
                        if (res.Count > 0)
                        {
                            ms.Write(buf, 0, res.Count);
                            if (ms.Length > 262_144) throw new InvalidDataException("Oversized bridge command");
                        }
                    }
                    while (!res.EndOfMessage);

                    string text = Encoding.UTF8.GetString(ms.ToArray());
                    if (string.IsNullOrWhiteSpace(text)) continue;

                    using JsonDocument doc = JsonDocument.Parse(text);
                    JsonElement root = doc.RootElement;
                    string type = root.TryGetProperty("type", out JsonElement t) ? (t.GetString() ?? string.Empty) : string.Empty;
                    // F1b accepts one welcome, heartbeats and (only with explicit L5
                    // negotiation) a table reply. No config, rescue, speech or seat commands.
                    if (_inProcessNativeMode)
                    {
                        if (link != _link || type == "bye" || res.MessageType != WebSocketMessageType.Text) return;
                        if (type == "menu_probe" && !_wsConnected && _nativeMode == NativeMode.Waiting &&
                            !link.MenuProbe && root.TryGetProperty("v", out var mv) && mv.GetInt32() == 1 &&
                            root.TryGetProperty("allowAutopilotInput",out var pre) && pre.ValueKind==JsonValueKind.False)
                        {
                            // No heartbeat, seat, action, solver, config or lease renewal.
                            link.MenuProbe = true;
                        }
                        else if (type == "welcome" && !_wsConnected &&
                            root.TryGetProperty("v", out var v) && v.GetInt32() == 1 &&
                            root.TryGetProperty("bridgeMode", out var watchMode) && watchMode.GetString() == "advisor_watch" &&
                            root.TryGetProperty("allowAutopilotInput", out var input) && input.ValueKind == JsonValueKind.False)
                        {
                            lock (_supervisorLock)
                            {
                                if (_link != link || _hostLease == null ||
                                    _nativeMode is not (NativeMode.Waiting or NativeMode.WatchWaiting)) return;
                                // Native ActionGate.stop() is irreversible even on a late ping. EnterWatch also
                                // keeps the managed read-only sampler ticking; without it no state is ever sent.
                                if (_enterWatch != null) _enterWatch(); else _hostLease(false);
                                _reader.EnableSearchRadar = false;
                                _reader.TargetEnding = "none";
                                _nativeMode = NativeMode.Watch;
                            }
                            if (reconnect) linkedCts.CancelAfter(5000);
                            LogMessage("[F1b] advisor_watch, input locked until exit");
                            await SendJsonAsync(ws, new { type = "f1_ready" }, linkedCts.Token);
                            _wsConnected = true; // First sample must follow the ready record.
                        }
                        else if (type == "welcome" && !_wsConnected &&
                            root.TryGetProperty("v", out var version) && version.GetInt32() == 1 &&
                            root.TryGetProperty("bridgeMode", out var mode) && mode.GetString() == "solver_autopilot" &&
                            root.TryGetProperty("allowAutopilotInput", out var allow) && allow.ValueKind == JsonValueKind.True &&
                            root.TryGetProperty("autopilotPaused", out var paused) && paused.ValueKind == JsonValueKind.False)
                        {
                            // Optional v1 fields. Reject malformed requests before taking the first lease.
                            double speed = 1;
                            if (root.TryGetProperty("timeDilation", out var dilation) &&
                                (dilation.ValueKind != JsonValueKind.Number || !dilation.TryGetDouble(out speed) ||
                                 !double.IsFinite(speed) || speed < 1 || speed > 10)) return;
                            if (root.TryGetProperty("enableFastSkip", out var skip) &&
                                skip.ValueKind is not (JsonValueKind.True or JsonValueKind.False)) return;
                            bool fastSkip = skip.ValueKind == JsonValueKind.True;
                            if (root.TryGetProperty("coinAim", out var aim) &&
                                aim.ValueKind is not (JsonValueKind.True or JsonValueKind.False)) return;
                            bool coinAim = aim.ValueKind == JsonValueKind.True;
                            bool h3 = root.TryGetProperty("tablePolicy", out var policy);
                            if (h3 && (policy.ValueKind != JsonValueKind.String || policy.GetString() != "H3" ||
                                _supervisor is not InProcessNativeSupervisor)) return;
                            bool routeH3 = root.TryGetProperty("routePolicy", out var route);
                            if (routeH3 && (!h3 || route.ValueKind != JsonValueKind.String || route.GetString() != "H3")) return;
                            if (root.TryGetProperty("enableRoomWalk", out var walk) &&
                                walk.ValueKind is not (JsonValueKind.True or JsonValueKind.False)) return;
                            bool roomWalk = walk.ValueKind == JsonValueKind.True;
                            if (roomWalk && !routeH3) return;
                            if (root.TryGetProperty("skipBattleMovies", out var battle) &&
                                battle.ValueKind is not (JsonValueKind.True or JsonValueKind.False)) return;
                            bool battleSkip = battle.ValueKind == JsonValueKind.True;
                            if (battleSkip && !h3) return;
                            lock (_supervisorLock)
                            {
                                if (_link != link || _nativeMode != NativeMode.Waiting || _hostLease?.Invoke(true) != true) return;
                                _reader.EnableSearchRadar = true;
                                _reader.TargetEnding = "none";
                                _supervisor.UpdateConfig(new AutopilotRuntimeConfig {
                                    BridgeMode = "solver_autopilot", AllowAutopilotInput = true, TableH3 = h3, RouteH3 = routeH3,
                                    EnableRoomWalk = roomWalk, EnableBattleSkip = battleSkip,
                                    EnableVisualRescue = false, PauseBeforeEndingChoice = true,
                                    AllowModelAct = false, AllowModelSpeak = false, FemmeEnabled = false,
                                    EnableFastSkip = fastSkip, CoinAim = coinAim, TimeDilation = speed, TargetEnding = "none"
                                });
                                _nativeMode = NativeMode.Autopilot;
                            }
                            LogMessage($"[F1b] L0 enabled, radar on, requested {speed}x, fastSkip={fastSkip}, coinAim={coinAim}, tableH3={h3}, routeH3={routeH3}, F8 locks until exit");
                            await SendJsonAsync(ws, new { type = "f1_ready", coinAim, enableRoomWalk = roomWalk ? true : (bool?)null,
                                skipBattleMovies = battleSkip ? true : (bool?)null,
                                routePolicy = routeH3 ? "H3" : null, tablePolicy = h3 ? "H3" : null }, linkedCts.Token);
                            _wsConnected = true;
                        }
                        else if (type == "decision_response" && _wsConnected && _nativeMode == NativeMode.Autopilot &&
                            _supervisor is InProcessNativeSupervisor supervisor && supervisor.Config.TableH3)
                        {
                            // A reply never renews the lease. Only store a single choice.
                            if (!root.TryGetProperty("turnToken", out var tok) || tok.ValueKind != JsonValueKind.String ||
                                tok.GetString() is not { Length: 32 } token) return;
                            string? action = root.TryGetProperty("actionId", out var id) && id.ValueKind == JsonValueKind.String
                                ? id.GetString() : null;
                            bool toast = false;
                            if (root.TryGetProperty("toast", out var toastValue))
                            {
                                if (toastValue.ValueKind == JsonValueKind.True) toast = true;
                                else action = null;
                            }
                            bool? front = null;
                            if (root.TryGetProperty("coinFront", out var coin))
                            {
                                if (coin.ValueKind is JsonValueKind.False or JsonValueKind.True) front = coin.GetBoolean();
                                else action = null;
                            }
                            lock (_supervisorLock)
                            {
                                if (link != _link || !_wsConnected || _nativeMode != NativeMode.Autopilot) return;
                                supervisor.ReceiveTableReply(token, action, front, toast);
                            }
                        }
                        else if (type == "ping" && _wsConnected)
                        {
                            if (reconnect && _nativeMode == NativeMode.Watch) linkedCts.CancelAfter(5000);
                            if (_nativeMode != NativeMode.Watch &&
                                (_nativeMode != NativeMode.Autopilot || _hostLease?.Invoke(true) != true)) return;
                            await SendJsonAsync(ws, new { type = "pong" }, linkedCts.Token);
                        }
                        else return;
                        continue;
                    }
                    if (link != _link || (!_wsConnected && type != "welcome" && type != "ping")) continue;
                    if (type == "ping")
                    {
                        await SendJsonAsync(ws, new { type = "pong", t = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() }, linkedCts.Token);
                    }
                    else if (type == "welcome" || type == "config_update")
                    {
                        bool cfgChanged = false;
                        if (root.TryGetProperty("enableSearchRadar", out JsonElement radarEl) &&
                            (radarEl.ValueKind == JsonValueKind.True || radarEl.ValueKind == JsonValueKind.False))
                        {
                            bool nextRadar = _cliForceSearchRadar || radarEl.GetBoolean();
                            if (_reader.EnableSearchRadar != nextRadar)
                            {
                                _reader.EnableSearchRadar = nextRadar;
                                cfgChanged = true;
                            }
                        }
                        if (root.TryGetProperty("targetEnding", out JsonElement endingEl) &&
                            endingEl.ValueKind == JsonValueKind.String)
                        {
                            string nextTarget = _cliTargetEnding ?? EndingRoutePlanner.NormalizeTargetEnding(endingEl.GetString());
                            if (!string.Equals(_reader.TargetEnding, nextTarget, StringComparison.Ordinal))
                            {
                                _reader.TargetEnding = nextTarget;
                                cfgChanged = true;
                            }
                        }

                        lock (_supervisorLock)
                        {
                            if (_link != link || (type == "welcome" && _wsConnected)) continue;
                            AutopilotRuntimeConfig cur = type == "welcome" ? new() : _supervisor.Config;
                            string nextMode = cur.BridgeMode;
                            if (root.TryGetProperty("bridgeMode", out JsonElement bmEl) && bmEl.ValueKind == JsonValueKind.String)
                            {
                                nextMode = bmEl.GetString() ?? cur.BridgeMode;
                            }
                            else if (root.TryGetProperty("mode", out JsonElement modeEl) && modeEl.ValueKind == JsonValueKind.String)
                            {
                                nextMode = modeEl.GetString() ?? cur.BridgeMode;
                            }
                            bool nextAllowInput = root.TryGetProperty("allowAutopilotInput", out JsonElement allowEl) &&
                                (allowEl.ValueKind == JsonValueKind.True || allowEl.ValueKind == JsonValueKind.False)
                                ? allowEl.GetBoolean()
                                : cur.AllowAutopilotInput;
                            string nextTimeoutPolicy = root.TryGetProperty("petTimeoutPolicy", out JsonElement polEl) && polEl.ValueKind == JsonValueKind.String
                                ? (polEl.GetString() ?? cur.PetTimeoutPolicy)
                                : cur.PetTimeoutPolicy;
                            bool nextPauseEnding = root.TryGetProperty("pauseBeforeEndingChoice", out JsonElement pauseEndEl) &&
                                (pauseEndEl.ValueKind == JsonValueKind.True || pauseEndEl.ValueKind == JsonValueKind.False)
                                ? pauseEndEl.GetBoolean()
                                : cur.PauseBeforeEndingChoice;
                            bool nextVisualRescue = root.TryGetProperty("enableVisualRescue", out JsonElement vrEl) &&
                                (vrEl.ValueKind == JsonValueKind.True || vrEl.ValueKind == JsonValueKind.False)
                                ? vrEl.GetBoolean()
                                : cur.EnableVisualRescue;
                            int nextMaxRescue = root.TryGetProperty("maxRescueSteps", out JsonElement mrEl) && mrEl.ValueKind == JsonValueKind.Number
                                ? Math.Clamp(mrEl.GetInt32(), 1, 10)
                                : cur.MaxRescueSteps;
                            string nextHotkey = root.TryGetProperty("emergencyStopHotkey", out JsonElement hkEl) && hkEl.ValueKind == JsonValueKind.String
                                ? (hkEl.GetString() ?? cur.EmergencyStopHotkey)
                                : cur.EmergencyStopHotkey;
                            bool nextPaused = root.TryGetProperty("autopilotPaused", out JsonElement pausedEl) &&
                                (pausedEl.ValueKind == JsonValueKind.True || pausedEl.ValueKind == JsonValueKind.False)
                                ? pausedEl.GetBoolean()
                                : cur.AutopilotPaused;
                            double nextTimeDilation = root.TryGetProperty("timeDilation", out JsonElement tdEl) && tdEl.ValueKind == JsonValueKind.Number
                                ? Math.Clamp(tdEl.GetDouble(), 1.0, 10.0)
                                : cur.TimeDilation;
                            bool nextFastSkip = root.TryGetProperty("enableFastSkip", out JsonElement fsEl) &&
                                (fsEl.ValueKind == JsonValueKind.True || fsEl.ValueKind == JsonValueKind.False)
                                ? fsEl.GetBoolean()
                                : cur.EnableFastSkip;

                            AutopilotRuntimeConfig updated = ReadStageConfig(root, cur) with
                            {
                                BridgeMode = nextMode,
                                AllowAutopilotInput = nextAllowInput,
                                TargetEnding = _reader.TargetEnding,
                                PetTimeoutPolicy = nextTimeoutPolicy,
                                PauseBeforeEndingChoice = nextPauseEnding,
                                EnableVisualRescue = nextVisualRescue,
                                MaxRescueSteps = nextMaxRescue,
                                EmergencyStopHotkey = nextHotkey,
                                AutopilotPaused = nextPaused,
                                TimeDilation = nextTimeDilation,
                                EnableFastSkip = nextFastSkip
                            };
                            if (type == "welcome" || !updated.CanChooseGlass) updated = updated with { FemmeEnabled = false };
                            bool needRecovery = _inProcessNativeMode
                                && updated.IsSolverAutopilotMode
                                && updated.AllowAutopilotInput
                                && !updated.AutopilotPaused
                                && (_supervisor.Status == AutopilotStatusId.Degraded
                                    || _supervisor.Status == AutopilotStatusId.Stopped
                                    || _supervisor.Status == AutopilotStatusId.PausedHuman);
                            if (type == "welcome" || updated != cur || needRecovery)
                            {
                                if (cur.CanChooseGlass && !updated.CanChooseGlass)
                                {
                                    link.ReleaseSeat = true;
                                    ++link.SeatEpoch;
                                }
                                if (cur.AllowModelSpeak && !updated.AllowModelSpeak) link.Subtitles?.Revoke();
                                if (cur.IsFemmeView != updated.IsFemmeView)
                                {
                                    ++link.ViewEpoch;
                                    _prev = null;
                                }
                                _supervisor.UpdateConfig(updated);
                                _wsConnected = true;
                                LogMessage($"[{(_inProcessNativeMode ? "dgr-inprocess" : "dgr-ue5-probe")}] cfg synced: mode={updated.BridgeMode} allowInput={updated.AllowAutopilotInput} paused={updated.AutopilotPaused} speed={updated.SafeTimeDilation:0.##}x fastSkip={updated.EnableFastSkip} target={updated.TargetEnding}");
                                if (!_inProcessNativeMode)
                                {
                                    _overrideMonitor.UpdateHotkey(updated.EmergencyStopHotkey);
                                }
                                cfgChanged = true;
                            }
                        }

                        if (cfgChanged)
                        {
                            _lastStateHash = string.Empty;
                            _lastAdviceKey = string.Empty;
                        }
                    }
                    else if (type == "say_command")
                    {
                        ReceiveSubtitle(link, root);
                    }
                    else if (type == "decision_response")
                    {
                        string turnToken = root.TryGetProperty("turnToken", out JsonElement tokEl) ? (tokEl.GetString() ?? string.Empty) : string.Empty;
                        string actionId = root.TryGetProperty("actionId", out JsonElement actEl) ? (actEl.GetString() ?? string.Empty) : string.Empty;
                        if (turnToken.StartsWith("f_", StringComparison.Ordinal) || _supervisor.Config.IsFemmeView)
                        {
                            lock (_supervisorLock)
                            {
                                if (_link == link && _wsConnected && !link.ReleaseSeat &&
                                    link.Seat?.Respond(turnToken, actionId, _supervisor.Config, Environment.TickCount64) == true)
                                    ReceiveSubtitle(link, root);
                            }
                            continue;
                        }
                        LiveSnapshot? curSnap = _prev ?? (_inProcessNativeMode ? null : _reader.TryReadSnapshot());
                        DecisionAck ack;
                        if (curSnap == null)
                        {
                            ack = new DecisionAck(turnToken, actionId, false, "未读取到游戏快照，无法执行决策");
                        }
                        else
                        {
                            lock (_supervisorLock)
                            {
                                ack = _supervisor.SubmitPetDecision(turnToken, actionId, curSnap);
                            }
                        }
                        if (ack.Ok) ReceiveSubtitle(link, root);
                        await SendJsonAsync(ws, new
                        {
                            type = "decision_ack",
                            actor = "player",
                            status = ack.Ok ? "submitted" : "rejected",
                            turnToken = ack.TurnToken,
                            executedActionId = ack.ActionId,
                            fallbackUsed = false,
                            fallbackReason = ack.Ok ? null : ack.DetailZh,
                            ok = ack.Ok,
                            detailZh = ack.DetailZh
                        }, linkedCts.Token);
                    }
                    else if (type == "rescue_command" && !_supervisor.Config.IsFemmeView)
                    {
                        await HandleRescueCommandAsync(ws, root, linkedCts.Token);
                    }
                    else if (type == "rescue_degrade" && !_supervisor.Config.IsFemmeView)
                    {
                        string reason = root.TryGetProperty("reasonZh", out JsonElement rEl) && rEl.ValueKind == JsonValueKind.String
                            ? (rEl.GetString() ?? "当前模型不支持图像视觉，降级为参谋模式")
                            : "当前模型不支持图像视觉，降级为参谋模式";
                        lock (_supervisorLock)
                        {
                            // Never self-lock pure silent in-process solver_autopilot into permanent Degraded!
                            if (!(_inProcessNativeMode && _supervisor.Config.IsSolverAutopilotMode))
                            {
                                _supervisor.DegradeToAdvisor(reason);
                                _overrideMonitor.Armed = false;
                            }
                        }
                        _lastStateHash = string.Empty;
                    }
                    else if (type == "bye")
                    {
                        linkedCts.Cancel();
                        break;
                    }
                }
            }
            catch (Exception ex) when (ex is OperationCanceledException or WebSocketException or JsonException or InvalidOperationException or IOException or InvalidDataException or FormatException)
            {
                if (!linkedCts.IsCancellationRequested) LogMessage($"[dgr] receive stopped: {ex.GetType().Name}");
            }
            finally
            {
                if (_inProcessNativeMode) _hostLease?.Invoke(false);
                lock (_supervisorLock)
                {
                    if (_link == link)
                    {
                        _wsConnected = false;
                        _pendingGameThreadTimeReset = true;
                    }
                }
                await linkedCts.CancelAsync();
            }
        }

        private async Task HandleRescueCommandAsync(ClientWebSocket ws, JsonElement root, CancellationToken ct)
        {
            string requestId = root.TryGetProperty("requestId", out JsonElement reqEl) ? (reqEl.GetString() ?? string.Empty) : string.Empty;
            string action = root.TryGetProperty("action", out JsonElement actEl) ? (actEl.GetString() ?? "capture") : "capture";
            string? rescueToken = root.TryGetProperty("rescueToken", out JsonElement tokEl) && tokEl.ValueKind == JsonValueKind.String ? tokEl.GetString() : null;
            string? key = root.TryGetProperty("key", out JsonElement keyEl) && keyEl.ValueKind == JsonValueKind.String ? keyEl.GetString() : null;
            int? durationMs = root.TryGetProperty("durationMs", out JsonElement durEl) && durEl.ValueKind == JsonValueKind.Number ? durEl.GetInt32() : null;
            double? deltaYaw = root.TryGetProperty("deltaYaw", out JsonElement yawEl) && yawEl.ValueKind == JsonValueKind.Number ? yawEl.GetDouble() : null;
            double? deltaPitch = root.TryGetProperty("deltaPitch", out JsonElement pitEl) && pitEl.ValueKind == JsonValueKind.Number ? pitEl.GetDouble() : null;
            double? nx = root.TryGetProperty("nx", out JsonElement nxEl) && nxEl.ValueKind == JsonValueKind.Number ? nxEl.GetDouble() : null;
            double? ny = root.TryGetProperty("ny", out JsonElement nyEl) && nyEl.ValueKind == JsonValueKind.Number ? nyEl.GetDouble() : null;
            bool showGrid = !root.TryGetProperty("showGrid", out JsonElement gEl) || gEl.ValueKind != JsonValueKind.False;
            string? reasonZh = root.TryGetProperty("reasonZh", out JsonElement rsnEl) && rsnEl.ValueKind == JsonValueKind.String ? rsnEl.GetString() : null;

            LiveSnapshot? snap = _inProcessNativeMode ? _prev : (_reader.TryReadSnapshot() ?? _prev);
            if (snap == null)
            {
                await SendJsonAsync(ws, new
                {
                    type = "rescue_result",
                    requestId,
                    ok = false,
                    action,
                    rescueToken,
                    status = _supervisor.Status.ToProtocolId(),
                    detailZh = "游戏进程未运行或未附着，无法执行截屏或救场动作",
                    stepsUsed = _supervisor.RescueStepsUsed,
                    maxSteps = _supervisor.Config.SafeMaxRescueSteps,
                    errorCode = "game_not_attached"
                }, ct);
                return;
            }

            RescueCommandResult cmdRes;
            if (_inProcessNativeMode && !string.Equals(action, "capture", StringComparison.OrdinalIgnoreCase))
            {
                var tcs = new TaskCompletionSource<RescueCommandResult>(TaskCreationOptions.RunContinuationsAsynchronously);
                lock (_pendingRescueWorkLock)
                {
                    _pendingGameThreadRescue?.Tcs.TrySetCanceled();
                    _pendingGameThreadRescue = (liveSnap => _supervisor.ExecuteRescueCommand(
                        liveSnap,
                        _reader.AttachedPid,
                        action,
                        rescueToken,
                        key,
                        durationMs,
                        deltaYaw,
                        deltaPitch,
                        nx,
                        ny,
                        showGrid,
                        reasonZh), tcs);
                }
                using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                timeoutCts.CancelAfter(2500);
                try
                {
                    cmdRes = await tcs.Task.WaitAsync(timeoutCts.Token);
                }
                catch (OperationCanceledException)
                {
                    tcs.TrySetCanceled();
                    cmdRes = new RescueCommandResult(false, action, rescueToken, _supervisor.Status.ToProtocolId(),
                        "等待 GameThread 执行救场指令超时", _supervisor.RescueStepsUsed, _supervisor.Config.SafeMaxRescueSteps, false, false);
                }
            }
            else
            {
                lock (_supervisorLock)
                {
                    cmdRes = _supervisor.ExecuteRescueCommand(
                        snap,
                        _reader.AttachedPid,
                        action,
                        rescueToken,
                        key,
                        durationMs,
                        deltaYaw,
                        deltaPitch,
                        nx,
                        ny,
                        showGrid,
                        reasonZh);
                }
            }

            // Wait briefly after a physical action so the game frame & UE5 telemetry update before capture
            if (cmdRes.Ok && cmdRes.ShouldCaptureScreenshot && !string.Equals(cmdRes.Action, "capture", StringComparison.OrdinalIgnoreCase))
            {
                await Task.Delay(300, ct);
                snap = _inProcessNativeMode ? (_prev ?? snap) : (_reader.TryReadSnapshot() ?? snap);
            }

            ScreenCaptureResult? cap = null;
            if (cmdRes.Ok && cmdRes.ShouldCaptureScreenshot)
            {
                cap = _capturer.CaptureGameClient(_reader.AttachedPid, showGrid: cmdRes.ShowGrid);
                if (cap.Ok)
                {
                    _consecutiveRescueCaptureFails = 0;
                }
                else
                {
                    _consecutiveRescueCaptureFails++;
                    if (_supervisor.Status == AutopilotStatusId.VisualRescue && _consecutiveRescueCaptureFails >= 2)
                    {
                        lock (_supervisorLock)
                        {
                            _supervisor.DegradeToAdvisor(cap.ErrorZh ?? "连续截屏失败，已降级为参谋观战");
                        }
                    }
                }
            }

            bool finalOk = cmdRes.Ok && (cmdRes.Action != "capture" || cap?.Ok == true);
            string detail = cmdRes.DetailZh;
            if (cap != null && !cap.Ok)
            {
                detail = cmdRes.Action == "capture"
                    ? (cap.ErrorZh ?? "截屏失败")
                    : $"{cmdRes.DetailZh}（复核截屏失败：{cap.ErrorZh}）";
            }

            await SendJsonAsync(ws, new
            {
                type = "rescue_result",
                requestId,
                ok = finalOk,
                action = cmdRes.Action,
                rescueToken = cmdRes.RescueToken,
                status = _supervisor.Status.ToProtocolId(),
                detailZh = detail,
                stepsUsed = cmdRes.StepsUsed,
                maxSteps = cmdRes.MaxSteps,
                width = cap?.Width ?? 0,
                height = cap?.Height ?? 0,
                captureMethod = cap?.Method,
                screenshotBase64 = cap?.Ok == true && cap.JpegBytes != null ? Convert.ToBase64String(cap.JpegBytes) : null,
                errorCode = cap?.Ok == false ? cap.ErrorCode : null,
                phase = snap.Phase,
                round = snap.Round,
                turn = snap.Turn,
                uiFocus = FormatUiFocusDto(snap.UiFocus)
            }, ct);
        }

        internal static string SerializePayload(object payload) => JsonSerializer.Serialize(payload, JsonOpts);

        private async Task SendJsonAsync(ClientWebSocket ws, object payload, CancellationToken ct)
        {
            string json = SerializePayload(payload);
            byte[] bytes = Encoding.UTF8.GetBytes(json);
            await _sendLock.WaitAsync(ct);
            try
            {
                if (ws.State == WebSocketState.Open)
                {
                    await ws.SendAsync(bytes, WebSocketMessageType.Text, endOfMessage: true, ct);
                }
            }
            finally
            {
                _sendLock.Release();
            }
        }

        public void Dispose()
        {
            if (_disposed) return;
            _disposed = true;
            _overrideMonitor.Dispose();
            _inputDriver.Dispose();
            _sendLock.Dispose();
        }
    }
}
