using System;
using System.Linq;
using System.Text.Json;
using System.Threading;
using Dgr.Solver.Model;
using Dgr.Ue5Probe;
using Dgr.Ue5Probe.Actuator;

namespace Dgr.Solver.Tests;

internal static partial class InProcessNativeTests
{
    private static readonly AutopilotRuntimeConfig H3 = new() {
        TableH3 = true, BridgeMode = "solver_autopilot", AllowAutopilotInput = true, TimeDilation = 2
    };

    public static void PublicDrinkIds()
    {
        static JsonElement[] Wire(LiveSnapshot snap) =>
            JsonSerializer.Deserialize<JsonElement[]>(BridgeSession.SerializePayload(BridgeSession.FormatCups(snap)))!
                .OrderBy(c => c.GetProperty("slot").GetInt32()).ToArray();

        var image = FragmentImage(true);
        image.Put(Left + 0x734, 80); // revealed Satavodka
        image.Put(Middle + 0x734, 20);
        image.Put(Right + 0x734, 20);
        using var reader = new Ue5MemoryReader(image.Memory);
        var snap = reader.TryReadSnapshot()!;
        var cups = Wire(snap);
        Assert(cups.Length == 3 && cups.All(c => c.GetProperty("knownEffectiveProof").GetInt32() == 5) &&
            cups[0].GetProperty("drinkId").GetInt32() == 80 &&
            cups.Skip(1).All(c => c.GetProperty("knowledgeSource").GetString() == "deduced" &&
                !c.TryGetProperty("drinkId", out _)), "only the revealed 5-degree cup may identify its drink");

        // A stale or unfiltered table must not turn a deduction into a reveal.
        var table = snap.SolverTable!;
        var reordered = table.Cups.Reverse().Select(c => c with { DrinkId = c.DrinkId ?? 20 }).ToArray();
        var shuffled = Wire(snap with { SolverTable = table with { Cups = reordered } });
        Assert(shuffled.Select(c => c.GetRawText()).SequenceEqual(cups.Select(c => c.GetRawText())),
            "join by slot and ignore private IDs");
        Assert(Wire(snap with { CupOrderEpoch = snap.CupOrderEpoch + 1 }).All(c => !c.TryGetProperty("drinkId", out _)),
            "expired knowledge after shuffle");

        image.Put(Middle + 0x2F0, 0x122000);
        cups = Wire(reader.TryReadSnapshot()!);
        Assert(cups[1].GetProperty("consumed").GetBoolean() && cups[1].GetProperty("drinkId").GetInt32() == 20 &&
            !cups[2].TryGetProperty("drinkId", out _), "public consumed cup and hidden neighbor");
    }

    private static void ReloadedHandPanel()
    {
        // R10 after three bar trips. Reuse a UClass address on the same turn,
        // then reuse the same name in a new round. The live reader must agree
        // with a fresh one and must stop recognizing the discarded panel.
        var m=FragmentImage(true);
        m.Memory.WriteSegment(m.Memory.ModuleBase+0x891BB08UL,BitConverter.GetBytes(9));
        void Obj(ulong i,ulong p,int name,string type)
        {
            m.Name(name,type); m.Put(0x103008+24*i,p); m.Put(0x103010+24*i,777);
            m.Put(p+12,i); m.Put(p+16,p+0x800); m.Put(p+0x818,(ulong)name);
        }
        const ulong panel=0x172000, button=0x173000;
        Obj(5,0x170000,660,"UINavPCComponent"); Obj(6,0x171000,720,"BCS_PlayerController");
        Obj(7,panel,780,"WB_OldBar_C"); Obj(8,button,840,"WB_ChoiseHandItem_Right_C");
        m.Put(0x1700E8,0x171000); m.Put(0x1700C0,panel); m.Put(0x11126C,10);
        m.Name(900,"UINavComponent"); m.Put(button+0x840,0x190000); m.Put(0x190018,900);
        m.Name(960,"WB_ChoiseHandItem_Right"); m.Name(1020,"bIsEnabled");
        m.Put(panel+0x850,0x191000); m.Put(0x191020,960); m.Put(0x191044,0x580);
        m.Put(0x191018,0x191100); m.Put(0x191120,1020); m.Put(0x191144,0x550);
        using var reader=new Ue5MemoryReader(m.Memory) {TableH3=true};
        Assert(reader.TryAttach(out _),"mock attach");
        NativeActionHandles Read()=>reader.TryReadAutopilotSnapshot()!.NativeHandles!;
        Assert(Read().HandCardsWidgetPtr==0 && !reader.IsObjectSubclassOf(panel,"BeforeStart") &&
            reader.FindPropertyOffsetByName(panel,"WB_ChoiseHandItem_Right")==0x580 &&
            reader.TryReadBoolProperty(panel,"bIsEnabled",out var old) && !old,"unrelated bar panel");
        m.Name(1080,"WB_MainGame_BeforeStart_V2_C"); m.Put(panel+0x818,1080);
        m.Put(0x191044,0x590); m.Put(panel+0x590,button); m.Put(0x191144,0x552); m.Byte(panel+0x552,1);
        var fresh=Read();
        Assert(fresh.HandCardsWidgetPtr==panel && fresh.DuelButtonCompPtr==button &&
            reader.TryReadBoolProperty(panel,"bIsEnabled",out var live) && live &&
            !reader.IsObjectSubclassOf(panel,"OldBar"), "recycled class must bind real duel button");
        m.Put(0x11126C,11); m.Put(0x191044,0x598); m.Put(panel+0x590,0); m.Put(panel+0x598,button);
        Assert(Read().DuelButtonCompPtr==button,"round boundary reloads the layout");
        m.Put(0x191044,0x5a0); m.Put(panel+0x598,0); m.Put(panel+0x5a0,button);
        Assert(Read().DuelButtonCompPtr==0 && Read().DuelButtonCompPtr==button,"cold reread after missed binding");
        m.Put(panel+0x818,780);
        Assert(Read().HandCardsWidgetPtr==0,"bar cannot retain previous hand");
    }

    private static void CheckBeforeReveal()
    {
        var card=new TrickCardInstance("sk_0_1","check","查验",DataAssetPtr:42);
        var initial=MakeSnap(focus:MakeFocus(activeWidget:"WB_MainGame_BeforeStart_V2_C"), tricks:[card],
            handles:MakeHandles(activeStatePhase:1,handCardsWidget:0x2100,duelButton:111,
            handCardWidgets:[new(55,56,42,1,"check",true,false)]));
        var hidden=initial.CupPosteriors.Select(c=>c with {KnownBaseProof=null,KnownEffectiveProof=null}).ToArray();
        var hand=initial with {CupPosteriors=hidden};
        var target=MakeHandles(topWidget:0,handLeft:0,handRight:0,registeredCupSlots:[0,1,2],
            activeStateClass:"GA_MainGameState_SelectTrickCard_C",activeStatePhase:1,
            activeSkillSelectGlass:"GA_SkillEffect_SelectGlass_CheckGlassAlcohol_C");
        var active=hand with {WaitingRevealAnimation=true,NativeHandles=target,PlayerTricks=[],
            UiFocus=MakeFocus(true,dialogueVisible:true,dialogueReqId:651)};
        var options=active.UiFocus!;
        foreach(var mode in new[]{"ok","disabled","rejected","busy","changed","wrong-skill","not-armed"})
        {
            var now=DateTime.UtcNow;
            var native=new RecordingNativeGameBridge();
            var sup=new InProcessNativeSupervisor(native,()=>now);
            sup.UpdateConfig(H3 with {EnableBattleSkip=mode!="disabled"});
            int Picks()=>native.Calls.Count(c=>c.Op=="SelectAndConfirmActor");
            if(mode!="not-armed")
            {
                var ask=sup.Tick(hand,0).NewDecisionRequest!;
                Assert(sup.ReceiveTableReply(ask.TurnToken,"trick:check#sk_0_1@cup_2",null) &&
                    sup.Tick(hand,0).TableDispatch?.Source=="H3","bound check");
            }
            now=now.AddMilliseconds(460);
            sup.Tick(active,0);
            Assert(Picks()==0,"do not pick while target opens");
            now=now.AddMilliseconds(755);
            if(mode=="busy")
            {
                foreach (var frame in new[] {
                    active with {UiFocus=options with {DialogueWaitingForNext=true}},
                    active with {UiFocus=options with {ChoiceCount=1}},
                    active with {UiFocus=options with {ActiveWidgetClass="WB_Choise_C"}},
                    active with {UiFocus=options with {WaitingInputCooldown=true}},
                    active with {UiFocus=options with {ActorSelectionEnabled=false}},
                    active with {NativeHandles=target with {TopUINavWidgetPtr=1}},
                    active with {NativeHandles=target with {CoinFlipAbilityActive=true}},
                    active with {NativeHandles=target with {RegisteredCupSlots=null}},
                    active with {NativeHandles=target with {RegisteredCupSlots=[0,1]}},
                }) sup.Tick(frame,0);
            }
            else if(mode=="changed")
            {
                foreach(var frame in new[]{
                    active with {CupOrderEpoch=90},active with {GameLevel=4},active with {Turn=85},
                    active with {PlayerTricks=[card]},active with {CupPosteriors=initial.CupPosteriors},
                    active with {CurrentActor="femme"},active with {IsReverseGlassSelect=true},
                    active with {NativeHandles=target with {PlayerActorPtr=11}},
                    active with {NativeHandles=target with {ActorSelectionSubsystemPtr=11}},
                    active with {NativeHandles=target with {CupSlotActorPtrs=
                        new System.Collections.Generic.Dictionary<int,ulong>{{0,0xA000},{1,0xA001},{2,0xDEAD}}}},
                }) sup.Tick(frame,0);
            }
            else if(mode=="wrong-skill")
                sup.Tick(active with {NativeHandles=target with {ActiveSkillSelectGlassClass="GA_SkillEffect_SelectGlass_RemoveGlass_C"}},0);
            else
            {
                native.ReturnTrue=mode!="rejected";
                var early=sup.Tick(active,0);
                Assert((early.ExecutedKeySummary!=null)==(mode=="ok"),"wait may only confirm a bound check: "+mode);
                if(mode=="rejected")
                {
                    native.ReturnTrue=true;
                    now=now.AddMilliseconds(1600);
                    Assert(sup.Tick(active,0).ExecutedKeySummary!=null,"same verified target after a refused call");
                }
                now=now.AddMilliseconds(1600);
                Assert(sup.Tick(active,0).NewDecisionRequest==null,"no action while waiting for the result");
            }
            Assert(Picks()==(mode=="rejected"?2:mode=="ok"?1:0),"no duplicate check target: "+mode);
            if(Picks()>0) Assert(native.Calls.Where(c=>c.Op=="SelectAndConfirmActor").All(c=>c.Detail.EndsWith("->0xA002")),
                "target stays bound to the requested cup");
        }
    }

    private static void CoinTargetBeforeReveal()
    {
        // R17 t7 and t15. The ability exists during selection, but both
        // the coin widget and its result must still be absent.
        const string coin="heaven_or_hell", skill="GA_SkillEffect_SelectGlass_ChangeDrinkByCoinflip_C";
        var card=new TrickCardInstance("sk_0_1",coin,"天堂地狱",DataAssetPtr:42);
        var hand=MakeSnap(focus:MakeFocus(false,activeWidget:"WB_MainGame_BeforeStart_V2_C"),tricks:[card],
            handles:MakeHandles(activeStatePhase:1,handCardsWidget:0x2100,duelButton:111,
                handCardWidgets:[new(55,56,42,1,coin,true,false)]));
        var target=MakeHandles(topWidget:0,handLeft:0,handRight:0,registeredCupSlots:[0,1,2],
            activeStateClass:"GA_MainGameState_SelectTrickCard_C",activeStatePhase:1,
            activeSkillSelectGlass:skill) with {CoinFlipAbilityActive=true,CoinTargetReady=true};
        var active=hand with {WaitingRevealAnimation=true,NativeHandles=target,PlayerTricks=[],UiFocus=MakeFocus(true)};
        foreach(var mode in new[]{"valid","disabled","no-aim","no-dispatch","late","busy","no-ownership"})
        {
            var now=DateTime.UtcNow;
            var native=new RecordingNativeGameBridge();
            var sup=new InProcessNativeSupervisor(native,()=>now);
            sup.UpdateConfig(H3 with {EnableBattleSkip=mode!="disabled",CoinAim=mode!="no-aim"});
            int Picks()=>native.Calls.Count(c=>c.Op=="SelectAndConfirmActor");
            if(mode!="no-dispatch")
            {
                var ask=sup.Tick(hand,0).NewDecisionRequest!;
                Assert(sup.ReceiveTableReply(ask.TurnToken,"trick:heaven_or_hell#sk_0_1@cup_2",true) &&
                    sup.Tick(hand,0).TableDispatch?.Source=="H3","bind coin target to real H3 hand dispatch");
            }
            now=now.AddMilliseconds(800);
            sup.Tick(active,0);
            Assert(Picks()==0,"the selection may still be opening");
            now=now.AddMilliseconds(mode=="late"?5400:400);
            if(mode=="busy")
            {
                foreach(var frame in new[] {
                    active with {UiFocus=active.UiFocus! with {DialogueWaitingForNext=true}},
                    active with {UiFocus=active.UiFocus! with {ActorSelectionEnabled=false}},
                    active with {UiFocus=active.UiFocus! with {WaitingInputCooldown=true}},
                    active with {NativeHandles=target with {CoinTargetReady=false}},
                    active with {NativeHandles=target with {CoinFlipAbilityActive=false}},
                    active with {NativeHandles=target with {CoinFlipQte=new(0,0,0,0,true)}},
                    active with {NativeHandles=target with {ActiveSkillSelectGlassClass="GA_SkillEffect_SelectGlass_CheckGlassAlcohol_C"}},
                    active with {NativeHandles=target with {TopUINavWidgetPtr=1}},
                    active with {NativeHandles=target with {RegisteredCupSlots=[0,1]}},
                }) sup.Tick(frame,0);
            }
            else if(mode=="no-ownership")
            {
                foreach(var frame in new[]{
                    active with {PlayerTricks=[card]},active with {Turn=85},active with {CurrentActor="femme"},
                    active with {CupOrderEpoch=90},active with {IsReverseGlassSelect=true},
                    active with {NativeHandles=target with {PlayerActorPtr=11}},
                    active with {NativeHandles=target with {ActorSelectionSubsystemPtr=11}},
                    active with {NativeHandles=target with {CupSlotActorPtrs=
                        new System.Collections.Generic.Dictionary<int,ulong>{{0,0xA000},{1,0xA001},{2,0xDEAD}}}}
                }) sup.Tick(frame,0);
            }
            else
            {
                sup.Tick(active,0);
                now=now.AddMilliseconds(600);
                sup.Tick(active,0);
            }
            Assert(Picks()==(mode=="valid"?1:0),"only confirm a fresh, pre-QTE target once: "+mode);
            Assert(sup.AppliedTimeDilation==1 && !native.Calls.Any(c=>c.Op is "ArmCoinFlipSnipe" or
                "RequestBattleMovieSkip" or "DialogueNext"),"no animation or QTE action during coin targeting");
            if(Picks()>0)Assert(native.Calls.Single(c=>c.Op=="SelectAndConfirmActor").Detail.EndsWith("->0xA002"),
                "remain bound to H3's exact cup");
        }
    }

    private sealed record ResetSample(int Id,int Level,int Index,int Turn,int Epoch,int Drunk,int Coins,int Foe,
        string Rule,int Blessing,int[] Before,int[] After,int[] OpenMs,int[] SpentMs,int RollMs,int ReadyMs,int[] UnknownMs);

    private static void ResetHandReadback()
    {
        const string panel="WB_MainGame_BeforeStart_V2_C", ability="GA_MainGameState_SelectTrickCard_C";
        var closed=MakeFocus(false);
        var open=MakeFocus(false,activeWidget:panel);
        var hidden=MakeHandles(topWidget:0,handLeft:0,handRight:0,activeStateClass:ability,activeStatePhase:1);
        var ledger=new Ue5MemoryReader.ResetHandLedger();
        static TrickCardInstance[] Cards(int level, params int[] ids) =>
            ids.Select((id,i) =>
            {
                var def=Dgr.Solver.Catalog.GameCatalog.FindTrick(id)!;
                return new TrickCardInstance($"sk_{i}_{id}",def.RuleId,$"{def.NameZh} Lv.{level}",level,
                    IsPassive:id==101,AutoRemoveRemainTurn:id==101?2:0,DataAssetPtr:(ulong)id);
            }).ToArray();
        LiveSnapshot Hand(TrickCardInstance[] cards) => MakeSnap(tricks:cards, focus:open,
            handles:MakeHandles(activeStateClass:ability,activeStatePhase:1,handCardsWidget:0x2100)) with
        {
            Progress=new TableProgress(4,0,0,1,4,true,false,0,0,false,false,[],[]),
            TurnUsedTricks=["恶魔的祝福 Lv.1×1"]
        };
        static TableState Table(LiveSnapshot s,TrickCardInstance[] cards) => new(
            s.Round,s.Turn,s.CupOrderEpoch,TurnPhase.TrickAndDrink,Seat.Player,
            new SeatState(Seat.Player,s.PlayerDrunk,s.PlayerCap,s.PlayerCoins,cards),
            new SeatState(Seat.Femme,s.FemmeDrunk,s.FemmeCap),s.ActiveRule,s.RemainingPool,[]);
        // Generated from the public F55 prefix. L6-reset-runtime.py --verify-tests
        // checks the visible windows and timings. No live memory or log is needed here.
        foreach (var sample in new[]
        {
            new ResetSample(655,1,2,15,1266,10,612,37,"demons_decree",0,[3,5,10,5,5,8,1,5,3],[2,3,2,10,10,4,10,3],[46,79],[451,478,585],595,6612,[46,79,451]),
            new ResetSample(664,1,2,16,1279,11,671,36,"none",1,[3,2,10,10,10,3,8,3],[7,3,10,1,6,4,3],[94],[446,460,583],598,6610,[]),
            new ResetSample(672,1,1,17,1292,12,704,41,"none",0,[3,10,6,3,8,101,3],[2,4,9,5,101,2],[3,62,95],[446,462,585],594,6595,[62,95,446]),
            new ResetSample(698,2,2,20,1330,24,600,44,"none",2,[5,2,10,5,3,1,1,6],[9,10,10,7,6,5,4],[95],[446,461,584],595,6095,[]),
            new ResetSample(737,3,0,26,1405,31,827,37,"none",2,[10,10,6,5,8,8,1,1],[2,6,3,1,5,8,9,1],[95],[456,461,584],607,6611,[]),
        })
        {
            var cards=Cards(sample.Level,sample.Before);
            var s=Hand(cards) with
            {
                GameLevel=4, Round=31, Turn=sample.Turn, CupOrderEpoch=sample.Epoch,
                PlayerDrunk=sample.Drunk, PlayerCap=50, PlayerCoins=sample.Coins,
                FemmeDrunk=sample.Foe, FemmeCap=162, ActiveRule=new(sample.Rule,sample.Rule),
                TurnUsedTricks=sample.Blessing==0?null:[$"恶魔的祝福 Lv.{sample.Blessing}×1"]
            };
            var spent=Cards(sample.Level,sample.Before.Where((_,i)=>i!=sample.Index).ToArray());
            var rolled=Cards(sample.Level,sample.After);
            var press=new TableChoice(sample.Id,"hand","H3",$"trick:resetting_shot#sk_{sample.Index}_10",null);
            foreach (bool split in new[]{true,false})
            {
                using var reader=new Ue5MemoryReader(new FakeInMemoryAccessor());
                var multipliers=new System.Collections.Generic.Dictionary<int,int>();
                (int Count,string[]? Entries) Frame(TrickCardInstance[] hand,UiFocusTelemetry ui,int ms,bool waiting=false)
                {
                    var h=sample.UnknownMs.Contains(ms)?hidden with {ActiveMainGameStateClass=null}:hidden;
                    var change=reader.ResetLedger.Observe(s.GameLevel,Table(s,hand),s.CupPosteriors,h,ui,ms);
                    return reader.UpdatePerTrayTrickUsageLedger(s.Phase,false,waiting,hand,s.CupPosteriors,
                        s.SlotLabels!,multipliers,s.PlayerDrunk,s.PlayerCap,change);
                }
                if (sample.Blessing>0) Frame(Cards(sample.Blessing,4).Concat(cards).ToArray(),open,-2);
                var baseline=Frame(cards,open,-1);
                var prior=s.TurnUsedTricks?.ToArray() ?? Array.Empty<string>();
                Assert((baseline.Entries ?? Array.Empty<string>()).SequenceEqual(prior),"original history");
                reader.ResetLedger.Dispatched(s,press,0);
                foreach (var ms in sample.OpenMs)
                    Assert(Frame(cards,open,ms).Count==prior.Length && reader.ResetLedger.Pending,
                        "unchanged read must not synthesize a debit");
                if (split)
                    foreach (var ms in sample.SpentMs)
                        Assert(Frame(spent,closed,ms).Count==prior.Length+1 && reader.ResetLedger.Pending,
                            "normal debit once during the movie");
                var expected=prior.Append(cards[sample.Index].DisplayNameZh+"×1").ToArray();
                var swapFrame=Frame(rolled,closed,sample.RollMs,true);
                var ready=Frame(rolled,open,sample.ReadyMs);
                Assert(!reader.ResetLedger.Pending && swapFrame.Count==expected.Length &&
                    ready.Count==expected.Length && ready.Entries!.SequenceEqual(expected),
                    $"single use, real history retained for #{sample.Id}, split={split}");
                var next=Frame(rolled.Skip(1).ToArray(),closed,sample.ReadyMs+500);
                Assert(next.Count==expected.Length+1 && next.Entries!.Last()==rolled[0].DisplayNameZh+"×1",
                    "first real card loss after re-roll is counted from the replacement baseline");
            }
        }

        var initial=Hand(Cards(1,10,5,8));
        var click=new TableChoice(12,"hand","H3","trick:resetting_shot#sk_0_10",null);
        var debit=Table(initial,Cards(1,5,8));
        var swap=Table(initial,Cards(1,3,2));
        foreach (var unrelated in new[]{click with {Source="Cortico"},click with {Stage="discard"},
                     click with {ActionId="trick:resetting_shot#sk_2_10"},click with {ActionId="turn:duel"}})
        {
            ledger.Dispatched(initial,click,0);
            ledger.Dispatched(initial,unrelated,100);
            Assert(!ledger.Pending,"unrelated dispatch clears stale receipts");
        }
        foreach (var invalid in new[]{initial with {Progress=null},initial with {IsDiscardMode=true},
                     initial with {PlayerTricks=[initial.PlayerTricks[0],initial.PlayerTricks[1] with {IsFaceDown=true}]}})
        {
            ledger.Dispatched(invalid,click,0);
            Assert(!ledger.Pending,"refuse incomplete or hidden hand");
        }
        foreach (string scenario in new[]{"expired","epoch","actor","phase","other-card","no-move","same-roll",
                     "real-use","bonus","passive","cup","skill","missing","modal","unknown","extra-loss","pause"})
        {
            ledger.Dispatched(initial,click,0);
            if (scenario is "same-roll" or "real-use" or "extra-loss")
                ledger.Observe(1,debit,initial.CupPosteriors,hidden,closed,450);
            if (scenario=="real-use")
                ledger.Dispatched(initial,click with {ActionId="trick:bell_of_confusion#sk_0_5"},510);
            if (scenario=="pause") ledger.Clear();
            if (scenario=="no-move")
                ledger.Observe(1,Table(initial,Cards(1,10,5,8)),initial.CupPosteriors,hidden,closed,450);
            var current=scenario switch
            {
                "epoch"=>swap with {CupOrderEpoch=3},
                "actor"=>swap with {CurrentActor=Seat.Femme},
                "phase"=>swap with {Phase=TurnPhase.RoundSettling},
                "other-card"=>Table(initial,Cards(1,10,8)),
                "no-move"=>Table(initial,Cards(1,10,5,8)),
                "same-roll"=>debit,
                "bonus"=>Table(initial,Cards(1,3,2,1)),
                "passive"=>Table(initial,Cards(1,101,3)),
                "extra-loss"=>Table(initial,Cards(1,5)),
                _=>swap
            };
            var h=scenario switch
            {
                "skill"=>hidden with {ActiveSkillSelectGlassClass="GA_SkillEffect_SelectGlass_CheckGlassAlcohol_C"},
                "unknown"=>hidden with {ActiveMainGameStateClass=null},
                _=>hidden
            };
            var ui=scenario switch
            {
                "no-move" or "same-roll"=>open,
                "modal"=>closed with {IsSettingConfirmModalOpen=true},
                "missing"=>null,
                _=>closed
            };
            var cups=initial.CupPosteriors.Select(c=>c with {Consumed=scenario=="cup" && c.SlotIndex==0}).ToArray();
            Assert(ledger.Observe(1,current,cups,h,ui,scenario=="expired"?3001:600)==null && !ledger.Pending,
                $"no correction after {scenario}");
            Assert(ledger.Observe(1,swap,initial.CupPosteriors,hidden,closed,620)==null,
                $"no carry into next card after {scenario}");
        }
    }

    public static void TableChoices()
    {
        ReloadedHandPanel();
        ResetHandReadback();
        CheckBeforeReveal();
        CoinTargetBeforeReveal();
        var now = DateTime.UtcNow;
        var native = new RecordingNativeGameBridge();
        var sup = new InProcessNativeSupervisor(native, () => now);
        var glass = MakeSnap(handles: MakeHandles(activeStatePhase: 2, registeredCupSlots: [0,1,2]), focus: MakeFocus());
        // 08:51:51 #6→#7. Check can transiently consume a cup, a real second
        // pick is required after Double-Fist, and a negative call is no receipt.
        foreach(var mode in new[]{"normal","double","double-label","refused","other-slot","new-turn","new-epoch","late"})
        {
            var mock=new RecordingNativeGameBridge();
            var guard=new InProcessNativeSupervisor(mock,()=>now);
            guard.UpdateConfig(H3);
            var open=glass with {ForcedDrinksRemaining=mode=="double"?2:1,
                TurnUsedTricks=mode=="double-label"?["双杯双饮 Lv.1×1"]:null};
            var proposal=guard.Tick(open,0).NewDecisionRequest!;
            Assert(guard.ReceiveTableReply(proposal.TurnToken,"drink:cup_1",null),"glass reply");
            mock.ReturnTrue=mode!="refused";
            var selected=guard.Tick(open,0);
            Assert((selected.TableDispatch!=null)==(mode!="refused"),"dispatch must be positive");
            now=now.AddMilliseconds(mode=="late"?600:25);
            var moving=open with {ForcedDrinksRemaining=1,Turn=open.Turn+(mode=="new-turn"?1:0),
                CupOrderEpoch=open.CupOrderEpoch+(mode=="new-epoch"?1:0),
                CupPosteriors=open.CupPosteriors.Select(c=>c.SlotIndex==(mode=="other-slot"?2:1)?
                    c with {Consumed=true}:c).ToArray()};
            var ask=guard.Tick(moving,0).NewDecisionRequest;
            Assert((ask==null)==(mode=="normal"),"only an exact acknowledged single pick can suppress requests: "+mode);
            Assert(mock.Calls.Count(c=>c.Op=="SelectAndConfirmActor")==1,"no second call on the transition");
        }
        sup.UpdateConfig(H3 with { AllowAutopilotInput = false });
        Assert(sup.Tick(glass,0).NewDecisionRequest == null && native.Calls.Count == 0, "Input lock");
        sup.UpdateConfig(H3);
        var r = sup.Tick(glass,0).NewDecisionRequest!;
        Assert(r is { TableStage: "glass", WaitForever: false, TimeoutMs: 750 } && r.LegalActions.Count == 3 &&
            sup.Tick(glass,0).NewDecisionRequest == null, "single prompt");
        Assert(!sup.ReceiveTableReply("wrong","drink:cup_0",null), "bad token");
        Assert(sup.ReceiveTableReply(r.TurnToken,"drink:cup_2",null) &&
            !sup.ReceiveTableReply(r.TurnToken,"drink:cup_0",null), "first reply wins");
        var changed = glass with { PlayerCoins = 99 };
        var second = sup.Tick(changed,0).NewDecisionRequest!;
        Assert(second.RequestId != r.RequestId && !sup.ReceiveTableReply(r.TurnToken,"drink:cup_0",null) &&
            !native.Calls.Any(c=>c.Op=="SelectAndConfirmActor"), "wallet change invalidates reply");
        Assert(!sup.ReceiveTableReply(second.TurnToken,"search:spot_13",null), "no non-table commands");
        var tick = sup.Tick(changed,0);
        Assert(tick.TableResult is { Source:"Cortico", Reason:"illegal" } &&
            native.Calls.Last().Detail.EndsWith("0xA001"), "illegal reply uses current solver");
        now = now.AddSeconds(2);
        var few = glass with { NativeHandles = glass.NativeHandles! with { RegisteredCupSlots = [0,2] } };
        var third = sup.Tick(few,0).NewDecisionRequest!;
        Assert(third.LegalActions.Count == 2 && !third.LegalActions.Any(c=>c.ActionId=="drink:cup_1"),"registration filter");
        now = now.AddMilliseconds(751);
        Assert(!sup.ReceiveTableReply(third.TurnToken,"drink:cup_2",null) &&
            sup.Tick(few,0).TableResult is { Source:"Cortico", Reason:"timeout" },"late reply");
        now = now.AddSeconds(2);
        var next = sup.Tick(glass,0).NewDecisionRequest!;
        Assert(sup.ReceiveTableReply(next.TurnToken,"drink:cup_2",null), "authorized");
        Assert(sup.Tick(glass,0).TableDispatch is { Source:"H3", ActionId:"drink:cup_2" } &&
            native.Calls.Last().Detail.EndsWith("0xA002"), "H3 overrides default");
        now = now.AddSeconds(2);
        var reverse = glass with { IsReverseGlassSelect = true };
        var unsupported = sup.Tick(reverse,0).NewDecisionRequest!;
        Assert(unsupported.LegalActions.Count == 0 &&
            !sup.ReceiveTableReply(unsupported.TurnToken,null,null) &&
            sup.Tick(reverse,0).TableResult is {Source:"Cortico", Reason:"host"}, "unsupported mechanic hands back one decision");
        now=now.AddSeconds(2);
        var rule = MakeSnap(phase:"femme_rule_reveal",focus:MakeFocus(activeWidget:"WB_Choise_C"),
            handles:MakeHandles(), ruleSuggestion:new(new("double","双倍"),null,100,true,0));
        var offer = sup.Tick(rule,0).NewDecisionRequest!;
        Assert(sup.ReceiveTableReply(offer.TurnToken,"rule:reroll",null), "affordable");
        var repriced = rule with { RuleSuggestion=rule.RuleSuggestion! with { ChangeCoinCost=200 } };
        var requote=sup.Tick(repriced,0).NewDecisionRequest!;
        Assert(requote.LegalActions.Single().ActionId=="rule:accept", "price changed");
        Assert(sup.ReceiveTableReply(requote.TurnToken,"rule:accept",null) &&
            sup.Tick(repriced,0).TableDispatch?.ActionId=="rule:accept","confirm once");
        var closing=repriced with {ActiveRule=rule.RuleSuggestion!.PrimaryRule};
        Assert(sup.Tick(closing,0).NewDecisionRequest==null,"applied offer must not trigger a second H3 request");
        Assert(sup.Tick(closing with { Turn=closing.Turn+1 },0).NewDecisionRequest!=null,"different turn must be evaluated");
        now=now.AddSeconds(2);
        var card=new TrickCardInstance("sk_0_1","check","查验",DataAssetPtr:42);
        var hand=MakeSnap(focus:MakeFocus(activeWidget:"WB_MainGame_BeforeStart_V2_C"), tricks:[card],
            handles:MakeHandles(activeStatePhase:1,handCardsWidget:0x2100,duelButton:111,
            handCardWidgets:[new(55,56,42,1,"check",true,false)]));
        var choose=sup.Tick(hand,0).NewDecisionRequest!;
        Assert(choose.LegalActions.Count==4 && sup.ReceiveTableReply(choose.TurnToken,"trick:check#sk_0_1@cup_2",null),
            "reachable card + 3 targets outside solver top 3");
        Assert(sup.Tick(hand,0).TableDispatch?.Source=="H3" && native.Calls.Last().Detail.EndsWith("0x38"), "exact widget");
        now=now.AddSeconds(1);
        var target=sup.Tick(glass,0);
        Assert(target.NewDecisionRequest==null && native.Calls.Last().Detail.EndsWith("0xA002"),"existing two-step target");
        var sealedHand=hand with { PlayerTricks=[card with {IsSealed=true}] };
        Assert(sup.Tick(sealedHand,0).NewDecisionRequest!.LegalActions.Single().ActionId=="turn:duel", "no sealed cards");
        var dr=hand with {
            IsDiscardMode=true,DiscardRequiredCount=1,PlayerHandOverflowCount=1,PlayerHandLimit=1,
            PlayerTricks=[card, new("sk_1_2","double_fist","双杯",DataAssetPtr:43)],
            NativeHandles=hand.NativeHandles! with {HandCardsDiscardMode=true,DiscardRequiredCount=1,
                HandCardWidgets=[new(58,59,43,2,"double_fist",true,false),new(55,56,42,1,"check",true,false)]} };
        now=now.AddMilliseconds(200);
        var drop=sup.Tick(dr,0).NewDecisionRequest!;
        Assert(drop.Discard![0].InstanceId=="sk_1_2" && drop.LegalActions.All(o=>o.ActionId!="discard:confirm") &&
            sup.ReceiveTableReply(drop.TurnToken,"discard:toggle_1",null),"discard order");
        Assert(sup.Tick(dr,0).TableDispatch?.ActionId=="discard:toggle_1" && native.Calls.Last().Op=="ToggleDiscardCard","discard click");
        var stopped=sup.Tick(glass,0).NewDecisionRequest!;
        sup.ToggleEmergencyStop();
        Assert(!sup.ReceiveTableReply(stopped.TurnToken,"drink:cup_2",null) &&
            sup.Tick(glass,0).Status==AutopilotStatusId.PausedHuman && native.LastTimeDilation==1, "pause restores speed");
        sup.ToggleEmergencyStop();
        var fresh=sup.Tick(glass,0).NewDecisionRequest!;
        sup.Tick(glass with {UiFocus=MakeFocus(dangerModal:true)},0);
        Assert(!sup.ReceiveTableReply(fresh.TurnToken,"drink:cup_2",null) && sup.Status==AutopilotStatusId.Stopped,"modal fuse");
    }

    // Real memory reader, session, worker and native supervisor. Only the memory
    // image and the final native calls are fakes. No game process or Windows APIs.
    public static int TableLoopback(string discovery)
    {
        var image=FragmentImage(true);
        image.Memory.WriteSegment(image.Memory.ModuleBase+0x891BB08UL,BitConverter.GetBytes(6));
        image.Name(660,"GA_MainGameState_SelectGlassPlayer_C");
        image.Put(0x151018,660);
        image.Name(720,"BCS_ActorSelectionSubsystem");
        image.Put(0x103008+24*5,0x170000);
        image.Put(0x17000C,5); image.Put(0x170010,0x170800); image.Put(0x170818,720);
        image.Put(0x170068,0x171000); image.Put(0x170070,3); image.Put(0x1700B0,1);
        image.Byte(0x1700FA,1);
        image.Put(0x111308,0); image.Put(0x111234,3); image.Put(0x111238,310);
        image.Put(0x111244,1); image.Put(0x11124C,3); image.Put(0x111250,75);
        image.Byte(0x111254,1); image.Put(0x111258,11); image.Put(0x11126C,7);
        image.Put(0x111274,0); image.Put(0x131124,11);
        ulong index=0;
        foreach(var cup in new[]{Left,Middle,Right}) {
            image.Put(0x171000+index*0x38,cup);
            image.Put(0x171030+index*0x38,++index==3 ? uint.MaxValue : index);
            image.Put(cup+0x734,cup==Left?10UL:20UL);
        }
        using var reader=new Ue5MemoryReader(image.Memory) {TableH3=true};
        Assert(reader.TryAttach(out _),"attach");
        var first=reader.TryReadAutopilotSnapshot();
        Assert(first?.Progress is {Xp:75, Earned:11, Lp:1, Hard:true, Souls.Length:1} &&
            first.NativeHandles?.RegisteredCupSlots?.Count==3,$"fixture {reader.ReadStage} {first?.Progress} {first?.NativeHandles?.RegisteredCupSlots?.Count}");
        var native=new RecordingNativeGameBridge();
        var sup=new InProcessNativeSupervisor(native);
        using var bridge=new BridgeSession(discovery,reader,33,inputDriver:new MockInputDriver(),
            inProcessNativeMode:true,supervisor:sup,hostLease:renew=>renew);
        using var cts=new CancellationTokenSource(TimeSpan.FromSeconds(8));
        var task=bridge.RunLoopAsync(cts.Token);
        while(!cts.IsCancellationRequested && !task.IsCompleted) {
            bridge.OnGameThreadTick();
            if(native.Calls.Any(c=>c.Op=="SelectAndConfirmActor")) { Thread.Sleep(200); break; }
            Thread.Sleep(15);
        }
        cts.Cancel();
        try { task.GetAwaiter().GetResult(); } catch(OperationCanceledException) when(cts.IsCancellationRequested) {}
        Assert(native.Calls.Count(c=>c.Op=="SelectAndConfirmActor")==1,"loopback click: "+sup.DetailZh);
        return 0;
    }

    // Advance the real reader one sample at a time over a synthetic UE table.
    // The test host asks for the next change only after receiving the last.
    public static int WatchLoopback(string discovery)
    {
        var image = FragmentImage(true);
        image.Put(0x111240, 0xfffffffe);
        image.Put(0x111244, 3);
        image.Put(0x11124C, 20);
        image.Put(0x111250, 750);
        image.Byte(0x111254, 1);
        image.Put(0x111258, 11);
        image.Put(0x11126C, 7);
        image.Put(0x111274, 2);
        image.Put(0x11424C, 1);
        image.Put(0x1142B4, 2);
        image.Put(0x1140C8, 0x119000);
        image.Put(0x1140D0, 1);
        image.Put(0x119000, 600);
        image.Put(0x118034, 101);
        image.Byte(0x1180A1, 0);
        image.Byte(0x1180A3, 1);
        image.Put(0x1180A4, 3);
        image.Name(660, "GA_MainGameState_Cheer_C");
        image.Name(720, "GA_MainGameState_BustBartender_C");
        image.Name(780, "GA_MainGameState_BustBoth_C");
        image.Name(840, "GA_MainGameState_BustPlayer_C");
        using var reader = new Ue5MemoryReader(image.Memory);
        Assert(reader.TryAttach(out _) && reader.TryReadSnapshot()?.Progress == null, "legacy probe stays unchanged");
        var watch = reader.TryReadWatchSnapshot(true)!;
        reader.TableH3 = true;
        var auto = reader.TryReadAutopilotSnapshot()!;
        Assert(watch.Progress != null && BridgeSession.SerializePayload(watch.Progress) ==
            BridgeSession.SerializePayload(auto.Progress!), "Watch and H3 must agree on public progress");
        reader.TableH3 = false;
        var native = new RecordingNativeGameBridge();
        int attempts = 0;
        using var bridge = new BridgeSession(discovery, reader, 33, inputDriver:new MockInputDriver(),
            inProcessNativeMode:true, supervisor:new InProcessNativeSupervisor(native),
            hostLease:renew => { if (renew) Interlocked.Increment(ref attempts); return false; });
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(12));
        var task = bridge.RunLoopAsync(cts.Token);
        while (Console.ReadLine() is { } cmd && cmd != "done")
        {
            switch (cmd)
            {
                case "first": break;
                case "progress": image.Put(0x111244, 2); break;
                case "passive": image.Put(0x1180A4, 2); break;
                case "incomplete": image.Put(0x114080, 2); break;
                case "hidden": image.Byte(0x118131, 1); break;
                case "cheer":
                    image.Put(0x114080, 1);
                    image.Put(0x123318, 0);
                    image.Put(0x132124, 80);
                    image.Byte(0x132120, 1);
                    image.Put(0x151018, 660);
                    break;
                case "win": image.Put(0x151018, 720); break;
                case "conflict": image.Put(0x151018, 780); break;
                case "tie": image.Put(0x131124, 35); image.Byte(0x131120, 1); break;
                case "loss":
                    image.Put(0x132124, 60);
                    image.Byte(0x132120, 0);
                    image.Put(0x151018, 840);
                    break;
                default: throw new ArgumentException(cmd);
            }
            bridge.OnGameThreadTick(0xffff);
        }
        cts.Cancel();
        task.GetAwaiter().GetResult();
        Assert(attempts == 0 && native.Calls.Count == 0 && !reader.TableH3 && !reader.EnableSearchRadar,
            "Watch attempted to use an actuator, an input lease, H3 or radar");
        return 0;
    }

    // L4 logs have no native pointers. Reconstruct the observed controls in a
    // fixture, then ask the actual L5 supervisor for its legal set.
    public static int ReplayOptions()
    {
        while(Console.ReadLine() is string line)
        {
            using var doc=JsonDocument.Parse(line);
            var r=doc.RootElement;
            string stage=r.GetProperty("stage").GetString()!;
            var cards=r.GetProperty("cards").EnumerateArray().Select((t,i)=>new TrickCardInstance(
                t.GetProperty("instanceId").GetString()!,t.GetProperty("ruleId").GetString()!,"card",
                DataAssetPtr:(ulong)i+1,IsSealed:t.TryGetProperty("isSealed",out _),
                IsFaceDown:t.TryGetProperty("isFaceDown",out _),IsPassive:t.TryGetProperty("isPassive",out _),
                DenyReason:t.GetProperty("usable").GetBoolean()?TrickUseDenyReason.None:TrickUseDenyReason.NotSelectable)).ToArray();
            bool discard=stage=="discard", hand=stage=="hand", glass=stage=="glass";
            var selected=r.GetProperty("selected").EnumerateArray().Select(v=>v.GetInt32()).ToArray();
            int required=r.GetProperty("required").GetInt32();
            var ws=cards.Select((c,i)=>new HandCardWidgetHandle((ulong)i+10,(ulong)i+20,c.DataAssetPtr,
                int.TryParse(c.InstanceId.Split('_').Last(),out int id)?id:0,c.RuleId,
                discard || c.DenyReason==TrickUseDenyReason.None,c.IsFaceDown,selected.Contains(i))).ToArray();
            var registered=r.GetProperty("slots").EnumerateArray().Select(v=>v.GetInt32()).ToArray();
            var h=MakeHandles(activeStatePhase:(byte)(glass?2:hand?1:0), registeredCupSlots:registered,
                handCardsWidget:hand||discard?0x2100UL:0, handCardWidgets:ws,duelButton:123,
                handCardsDiscard:discard,discardRequired:required,discardSelected:selected.Length,discardCanConfirm:required>0 && selected.Length==required);
            var s=MakeSnap(handles:h,focus:MakeFocus(activeWidget:hand||discard?"WB_MainGame_BeforeStart_V2_C":glass?null:"WB_Choise_C"),
                tricks:cards,phase:r.GetProperty("phase").GetString()!,
                rack:stage=="rack"?new([new("hellmouth","A",1)],10,10,r.GetProperty("can").GetBoolean()):null,
                ruleSuggestion:stage=="rule"?new(new("double","双倍"),null,r.GetProperty("fee").GetInt32(),r.GetProperty("can").GetBoolean(),0):null)
                with {PlayerCoins=r.GetProperty("coins").GetInt32(),IsDiscardMode=discard,DiscardRequiredCount=required,
                      DiscardSelectedCount=selected.Length,PlayerHandLimit=Math.Max(1,cards.Length-required)};
            var sup=new InProcessNativeSupervisor(new RecordingNativeGameBridge());
            sup.UpdateConfig(H3);
            var req=sup.Tick(s,0).NewDecisionRequest;
            Console.WriteLine(JsonSerializer.Serialize(new {stage=req?.TableStage,legalActions=req?.LegalActions.Select(o=>new {actionId=o.ActionId}),
                discard=req?.Discard?.Select(o=>new {instanceId=o.InstanceId,selected=o.Selected})}));
        }
        return 0;
    }
}
