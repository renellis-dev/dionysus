using System;
using System.Linq;
using System.Text.Json;
using Dgr.Solver.Model;
using Dgr.Ue5Probe;
using Dgr.Ue5Probe.Actuator;

namespace Dgr.Solver.Tests;
internal static partial class InProcessNativeTests
{
    public static void L6Route()
    {
        Assert(Ue5MemoryReader.EmptySelection(0,0,0,new byte[24]) &&
            !Ue5MemoryReader.EmptySelection(null,0,0,new byte[24]) &&
            !Ue5MemoryReader.EmptySelection(1,1,0,new byte[24]) &&
            !Ue5MemoryReader.EmptySelection(1,1,1,new byte[24]) &&
            !Ue5MemoryReader.EmptySelection(0,1,0,new byte[24]) &&
            !Ue5MemoryReader.EmptySelection(0,0,null,new byte[24]) &&
            !Ue5MemoryReader.EmptySelection(0,0,0,null) &&
            !Ue5MemoryReader.EmptySelection(0,0,0,new byte[23]) &&
            Enumerable.Range(0,24).All(i=>{var b=new byte[24]; b[i]=1;
                return !Ue5MemoryReader.EmptySelection(0,0,0,b);}),"only a proven empty resumed actor selector");
        Assert(Ue5MemoryReader.PromptKind("要覆盖当前存档吗？\n（等级和硬币数值将会保留）")=="overwrite" &&
            Ue5MemoryReader.PromptKind("是否跳过过场， 直到开始首场对决？")=="skip" &&
            new string?[]{null,"要覆盖当前存档吗？","SYS_05BTN_TTL_081","SYS_05BTN_TTL_071","SYS_CONTINUE_EVE_SKIP_NORMAL"}
                .All(t=>Ue5MemoryReader.PromptKind(t)=="unknown"), "exact menu prompts");
        var now = DateTime.UtcNow;
        var b = new RecordingNativeGameBridge();
        var cfg = new AutopilotRuntimeConfig {BridgeMode="solver_autopilot", TableH3=true,
            RouteH3=true, AllowAutopilotInput=true, TargetEnding="none", EnableVisualRescue=false};
        var sup = new InProcessNativeSupervisor(b,()=>now);
        sup.UpdateConfig(cfg);
        SupervisorTickOutput Tick(LiveSnapshot frame, int ms=150) {
            now=now.AddMilliseconds(ms);
            return sup.Tick(frame,1);
        }
        var progress=new TableProgress(3,75,0,1,3,true,false,0,0,false,false,[],[]);
        var radar=new[] {
            new SearchRadarTarget(9,"墙镜","special_silver01","钥匙","special",0,"",90,IsKeySoul:true),
            new SearchRadarTarget(7,"挂画","unique_greed01","贪婪","unique",50,"",88),
            new SearchRadarTarget(4,"无绑定","unique_sloth01","怠惰","unique",50,"",50)
        };
        var exp = new BarExplorationSnapshot(true,2,2,1,[],RadarEnabled:true,RadarTargets:radar);
        var h=MakeHandles(topWidget:0,handLeft:0,handRight:0,activeSpots:[13,9,7]) with {SearchPlayerPossessed=true};
        var s=MakeSnap(focus:MakeFocus(false),handles:h,phase:"bar_exploration",exploration:exp) with {
            Round=3, PlayerCoins=200, Progress=progress, PendingSouls=[] };
        var gameMenu=s with {UiFocus=MakeFocus(false,activeWidget:"WB_GameMenu_C",gameMenu:true)};
        Assert(Tick(gameMenu).Status==AutopilotStatusId.PausedHuman &&
            Tick(gameMenu,4500).Status==AutopilotStatusId.PausedHuman &&
            !b.Calls.Any(c=>c.Op=="SimulateUINavReturn" || c.Op=="InteractSearchSpot"),
            "H3 cannot close the player's pause menu or start bar actions behind it");
        var resumed=s with { UiFocus=MakeFocus(true),Story=new StoryFrame(false,false,false,1,[],[],[],[],[],[]) };
        Tick(resumed);
        Assert(Tick(resumed,3200).NewDecisionRequest==null,"never infer empty selection from the bar alone");
        resumed=resumed with {NativeHandles=h with {EmptyResumeSelector=true}};
        Tick(resumed);
        Assert(Tick(resumed,3200).NewDecisionRequest?.TableStage=="search","resume with verified empty selector");
        var talk=new StoryCommand("CS_Serach_ConfirmFinishSearch","BCS_ChobiCommand_Dialogue",70,33);
        var ask=resumed with {GameLevel=2,Round=6,Exploration=exp with {GameLevel=2,BarDrinkUsed=true},
            Story=resumed.Story! with {Scripts=[talk]}, UiFocus=MakeFocus(true,dialogueVisible:true,
                dialogueWaitingNext:true,dialogueReqId:1),
            NativeHandles=resumed.NativeHandles! with { InteractingSpotId=13,CurrentInteractingObjectPtr=0x4277 }};
        Tick(ask with {NativeHandles=ask.NativeHandles with {EmptyResumeSelector=false}});
        Tick(ask with {UiFocus=ask.UiFocus with {SelectedCupSlot=0}});
        Tick(ask with {Story=ask.Story with {Registered=[new(0x7788,"BP_Glass_C","1")]}});
        Tick(ask with {Story=ask.Story with {Scripts=[talk with {Command="BCS_ChobiCommand_WaitSelectGlass"}]}});
        Tick(ask with {Story=ask.Story with {Scripts=[talk,talk]}});
        Assert(!b.Calls.Any(c=>c.Op=="DialogueNext"),"resume cannot bypass target, glass selection or an ambiguous command");
        Tick(ask);
        Tick(ask);
        Assert(b.Calls.Count(c=>c.Op=="DialogueNext")==1,"resumed bar dialogue can advance once at an empty selector");
        // 10:28:16 seq 15. A continued game can keep its empty world selector
        // enabled while the three-item E120 menu is the actual input owner.
        string[] keys=["KEY_GOLD","KEY_SILVER"];
        var seat=talk with {Command="BCS_ChobiCommand_WaitChoice",ChoiceBound=true};
        var resumeMenu=ask with {GameLevel=3,Round=15,PlayerCoins=533,
            Exploration=exp with {GameLevel=3,BarDrinkUsed=true,OwnedKeyItems=keys},
            Progress=progress with {Wins=4,Keys=keys},
            Story=ask.Story with {Wins=4,Keys=keys,Scripts=[seat]},
            UiFocus=MakeFocus(true,activeWidget:"WB_ChoiseSimple_C",choiceCount:3,focusedChoiceIndex:0,
                choiceTexts:["想继续","想开门","继续探索"],dialogueVisible:true,dialogueReqId:3),
            NativeHandles=ask.NativeHandles with {TopUINavWidgetPtr=48,ChoiceButtonCompPtrs=[80,81,82]}};
        var handles=resumeMenu.NativeHandles;
        foreach(var blocked in new[]{
            resumeMenu with {NativeHandles=handles with {EmptyResumeSelector=false}},
            resumeMenu with {NativeHandles=handles with {InteractingSpotId=4}},
            resumeMenu with {NativeHandles=handles with {CurrentInteractingObjectPtr=0}},
            resumeMenu with {NativeHandles=handles with {ActiveSearchSpotIds=[9,7]}},
            resumeMenu with {UiFocus=resumeMenu.UiFocus with {SelectedCupSlot=0}},
            resumeMenu with {Story=resumeMenu.Story with {Registered=[new(66,"BP_Glass_C","1")]}},
            resumeMenu with {Story=resumeMenu.Story with {Scripts=[seat with {ChoiceBound=false}]}},
            resumeMenu with {Story=resumeMenu.Story with {Scripts=[seat with {Asset="CS_EVENT_120_00"}]}},
            resumeMenu with {Story=resumeMenu.Story with {Scripts=[seat,seat]}},
            resumeMenu with {Story=resumeMenu.Story with {RunEndings=[8]}},
            resumeMenu with {NativeHandles=handles with {ChoiceButtonCompPtrs=[80,81,80]}}
        }) Tick(blocked,1200);
        Assert(!b.Calls.Any(c=>c.Op=="ClickUINavComponent"),"require a bound, clear resumed stool menu");
        Tick(resumeMenu,1200);
        Tick(resumeMenu);
        Assert(b.Calls.Count(c=>c.Op=="ClickUINavComponent")==1 &&
            b.Calls.Last(c=>c.Op=="ClickUINavComponent").Detail.EndsWith("->0x50"),
            "continue E120 from a resumed bar only once at verified spot 13");
        sup.ToggleEmergencyStop();
        b=new RecordingNativeGameBridge();
        sup=new InProcessNativeSupervisor(b,()=>now);
        sup.UpdateConfig(cfg);
        Tick(s);
        var wait=Tick(s,3200).NewDecisionRequest;
        Assert(wait?.TableStage=="search" && wait.LegalActions.Select(o=>o.ActionId).SequenceEqual(
            ["search:spot_9","search:spot_7","search:spot_13"]), "only live targets and normal exit");
        Assert(sup.ReceiveTableReply(wait!.TurnToken,"search:spot_7",null),"accept public spot");
        var changed=s with {PlayerCoins=199};
        var again=Tick(changed);
        Assert(again.NewDecisionRequest?.TableStage=="search" && !b.Calls.Any(c=>c.Op=="InteractSearchSpot"),
            "invalidate on price or balance change");
        Assert(!sup.ReceiveTableReply(wait.TurnToken,"search:spot_9",null),"old token revoked");
        Assert(sup.ReceiveTableReply(again.NewDecisionRequest!.TurnToken,"search:spot_7",null),"accept current spot");
        Assert(Tick(changed).TableDispatch is {Stage:"search",Source:"H3",ActionId:"search:spot_7"} &&
            b.Calls.Last()==("InteractSearchSpot","0x4000:7"), "live dispatch");
        var offer=new SoulChoicePreview("unique_greed01","贪婪","unique",50,"",true,SpotId:7);
        var sh=MakeHandles(interactingObj:0x4321) with { SearchPlayerPossessed=true,InteractingSpotId=7 };
        var shop=s with { NativeHandles=sh, UiFocus=MakeFocus(false,activeWidget:"WB_Choise_C"),
            Exploration=exp with {ActiveSoulChoice=offer}, SolverTopK=[s.SolverTopK![0] with {ActionId="soul:reject"}] };
        var question=new StoryCommand("CS_Search_InteractSoul","BCS_ChobiCommand_ChoiceDialogue",80,81);
        var shopping=h with {CurrentInteractingObjectPtr=0x4321, InteractingSpotId=7, EmptyResumeSelector=true};
        var askShop=shop with {NativeHandles=shopping, Story=resumed.Story! with {Scripts=[question]},
            UiFocus=MakeFocus(true,dialogueVisible:true,dialogueWaitingNext:true,dialogueReqId:15)};
        foreach(var invalid in new[] {
            askShop with {NativeHandles=shopping with {EmptyResumeSelector=false}},
            askShop with {NativeHandles=shopping with {InteractingSpotId=8}},
            askShop with {NativeHandles=shopping with {TopUINavWidgetPtr=99}},
            askShop with {UiFocus=askShop.UiFocus! with {SelectedActorName="Cup"}},
            askShop with {Story=askShop.Story! with {Scripts=[question,question]}},
            askShop with {Story=askShop.Story! with {Scripts=[question with {Asset="CS_EVENT_120_00"}]}},
            askShop with {Story=askShop.Story! with {Scripts=[question with {Instance=0}]}},
            askShop with {Story=askShop.Story! with {Scripts=[new("CS_Search_AcquireSoul","BCS_ChobiCommand_AcceptDialogue",80,81)]}}
        }) Tick(invalid);
        Assert(!b.Calls.Any(c=>c.Op=="DialogueNext"),"Only advance the matched, pending shop");
        Tick(askShop); Tick(askShop);
        Assert(b.Calls.Count(c=>c.Op=="DialogueNext")==1,"Continue the shop's ChoiceDialogue on an empty selector");
        var req=Tick(shop,300).NewDecisionRequest;
        Assert(req?.TableStage=="soul" && req.LegalActions.Count==2,"real two-hand soul choice");
        Assert(sup.ReceiveTableReply(req!.TurnToken,"soul:acquire",null),"allow affordable H3 buy");
        var bought=Tick(shop);
        Assert(bought.SoulDispatch?.Side=="right" && bought.TableDispatch?.Source=="H3","H3 overrides reject");
        Assert(BridgeSession.NativeActionEvents(shop,bought).Last().ToString()!.Contains("tableDecision"),"link soul receipt");
        Assert(Tick(shop,300).NewDecisionRequest==null,"no repurchase during lingering offer");
        var accepted=askShop with {PlayerCoins=150,UiFocus=askShop.UiFocus! with {DialogueRequestId=16},
            Story=askShop.Story! with {Scripts=[new("CS_Search_AcquireSoul","BCS_ChobiCommand_AcceptDialogue",83,84)]}};
        Tick(accepted with {NativeHandles=shopping with {EmptyResumeSelector=false}});
        Tick(accepted);
        Assert(b.Calls.Count(c=>c.Op=="DialogueNext")==2,"AcceptDialogue after this offer");
        var receipt=accepted with {Story=accepted.Story! with {
            Scripts=[new("CS_Search_AcquireSoul","BCS_ChobiCommand_ShowSoulResult",85,84)]},
            UiFocus=MakeFocus(true,activeWidget:"WB_SoulResult_C") with {FocusedButtonText="OK"},
            NativeHandles=shopping with {TopUINavWidgetPtr=0x4200, InfoOkButtonPtr=0x5200, InfoReady=true}};
        Tick(receipt with {UiFocus=receipt.UiFocus! with {ActiveWidgetClass="WB_TutorialDialog_C"}});
        Tick(receipt with {NativeHandles=receipt.NativeHandles! with {EmptyResumeSelector=false}});
        Assert(!b.Calls.Any(c=>c.Detail.EndsWith("->0x5200")), "No mismatched receipt");
        Tick(receipt); Tick(receipt);
        Assert(b.Calls.Count(c=>c.Detail.EndsWith("->0x5200"))==1,"Confirm the matching result once");
        foreach (var test in new[]{"normal","continued","off","refused","unpaid","declined","unrelated","stale","changed"})
        {
            var api=new RecordingNativeGameBridge();
            var controller=new InProcessNativeSupervisor(api,()=>now);
            controller.UpdateConfig(cfg with {EnableBattleSkip=test!="off"});
            var prompt=controller.Tick(shop,0).NewDecisionRequest!;
            Assert(controller.ReceiveTableReply(prompt.TurnToken,test=="declined"?"soul:skip":"soul:acquire",null),"reward choice");
            now=now.AddMilliseconds(200);
            Assert(controller.Tick(shop,0).SoulDispatch!=null,"positive offer button");
            now=now.AddMilliseconds(test=="stale"?7100:800);
            var movie=new BattleMovie(777,778,"soul",true,false);
            var live=h with {CurrentInteractingObjectPtr=0x4321,InteractingSpotId=7,BattleMovie=movie};
            var prayer=new StoryCommand("CS_Search_AcquireSoul","BCS_ChobiCommand_PlaySkillMovie",600,601);
            var frame=shop with {PlayerCoins=test=="unpaid"?200:150, NativeHandles=live,
                UiFocus=MakeFocus(false,dialogueVisible:true,dialogueReqId:420),
                Story=new StoryFrame(false,false,false,1,[],[],[],[],[prayer],[])};
            api.ReturnTrue=test!="refused";
            if(test=="unrelated")
            {
                foreach(var extra in new[]{
                    frame with {Story=frame.Story! with {Scripts=[prayer with {Asset="CS_Search_GetKey_Gold"}]}},
                    frame with {Story=frame.Story! with {Scripts=[prayer,prayer]}},
                    frame with {UiFocus=frame.UiFocus! with {ActiveWidgetClass="WB_ItemGet_C"}},
                    frame with {UiFocus=frame.UiFocus! with {ActorSelectionEnabled=true}},
                    frame with {UiFocus=frame.UiFocus! with {DialogueWaitingForNext=true}},
                    frame with {NativeHandles=live with {CoinFlipAbilityActive=true}},
                    frame with {NativeHandles=live with {BattleMovie=movie with {Kind="trick"}}},
                    frame with {NativeHandles=live with {BattleMovie=movie with {Pressed=true}}},
                    frame with {Exploration=exp with {ActiveSoulChoice=offer with {IsKeySoul=true}}},
                    frame with {Exploration=exp with {ActiveSoulChoice=offer with {SoulKey="different"}}},
                }) controller.Tick(extra,0);
            }
            else
            {
                if(test=="continued") frame=frame with {UiFocus=frame.UiFocus! with {ActorSelectionEnabled=true},
                    NativeHandles=live with {EmptyResumeSelector=true}};
                if(test=="changed")controller.Tick(frame with {NativeHandles=live with {InteractingSpotId=8}},0);
                var first=controller.Tick(frame,0);
                Assert((first.ExecutedKeySummary?.Contains("取魂演出")==true)==(test is "normal" or "continued"),"skip credit "+test);
                now=now.AddMilliseconds(800);
                controller.Tick(frame,0);
            }
            Assert(api.Calls.Count(c=>c.Op=="RequestBattleMovieSkip")==(test is "normal" or "continued" or "refused"?1:0),
                "one opt-in movie request per paid non-key purchase, even if refused: "+test);
        }
        sup.ToggleEmergencyStop();
        Assert(!sup.ReceiveTableReply(req.TurnToken,"soul:skip",null), "stop revokes old replies");
        b=new RecordingNativeGameBridge();
        sup=new InProcessNativeSupervisor(b,()=>now);
        sup.UpdateConfig(cfg);
        s=s with {GameLevel=2,Round=6,Exploration=exp with {GameLevel=2}};
        Tick(s);
        var exit=Tick(s,3200).NewDecisionRequest!;
        Assert(sup.ReceiveTableReply(exit.TurnToken,"search:spot_13",null,true),"toast on stool only");
        Assert(Tick(s).TableDispatch?.ActionId=="search:spot_13","stool selected");
        const string stool="CS_Serach_ConfirmFinishSearch";
        var story=new StoryFrame(false,false,false,1,[],[],[],[],
            [new(stool,"BCS_ChobiCommand_WaitChoiceWithHelp",61,50)],[]);
        var menu=s with {Story=story,NativeHandles=MakeHandles(handLeft:0,handRight:0,
                choiceBtns:[0x1001,0x1002,0x1003],interactingObj:0x4277) with {SearchPlayerPossessed=true, InteractingSpotId=13},
            UiFocus=MakeFocus(false,activeWidget:"WB_ChoiseSimple_C",choiceCount:3,
                choiceTexts:["继续探索","陪我喝一杯","和梵一决胜负"])};
        var ack=Tick(menu,2500);
        Assert(ack.ExecutedKeySummary?.Contains("陪我喝一杯")==true && b.Calls.Last().Detail.EndsWith("->0x1002"),
            "exact label, despite different button order: "+sup.DetailZh);
        var glass=new StoryCommand(stool,"BCS_ChobiCommand_WaitSelectGlass",62,50) {SourceProof="continuous_expired"};
        var selection=story with {Scripts=[glass],ToastProbe="id_only",Registered=[new(0x7788,"BP_Glass_C","1")]};
        var preview=s with {Story=selection,UiFocus=MakeFocus(true,dialogueVisible:true,dialogueReqId:401),
            NativeHandles=h with {InteractingSpotId=13,CurrentInteractingObjectPtr=0x4277},
            Exploration=s.Exploration! with {BarDrinkUsed=true}};
        Tick(preview with {Story=selection with {Registered=[new(0x7788,"BP_Glass_C","继续干杯")]}},350);
        Tick(preview with {Story=selection with {Registered=[new(0x7788,"BP_Glass_C","1"),new(0x7789,"BP_Glass_C","1")]}});
        Tick(preview with {Story=selection with {Scripts=[glass with {Asset="?"}]}});
        Tick(preview with {Story=selection with {Scripts=[glass with {Instance=51}]}});
        Tick(preview with {Story=selection with {Scripts=[glass,glass]}});
        Tick(preview with {Story=selection with {ToastProbe="unverified_drink"}});
        Tick(preview with {NativeHandles=preview.NativeHandles! with {CurrentInteractingObjectPtr=0x4278}});
        Tick(preview with {NativeHandles=preview.NativeHandles! with {InteractingSpotId=2}});
        Tick(preview with {NativeHandles=preview.NativeHandles! with {ActorSelectionSubsystemPtr=0x9999}});
        Tick(preview with {UiFocus=preview.UiFocus! with {DialogueWaitingForNext=true}});
        Assert(!b.Calls.Any(c=>c.Op=="SelectAndConfirmActor"),"wrong or ambiguous props rejected");
        Tick(preview,350);
        Tick(preview,3000);
        Assert(b.Calls.Count(c=>c.Op=="SelectAndConfirmActor" && c.Detail.EndsWith("->0x7788"))==1,"unique toast prop once");
        var returned=preview with {Story=selection with {Scripts=[],Registered=[]}, NativeHandles=h,UiFocus=MakeFocus(false)};
        Tick(returned,3000);
        var repeat=Tick(returned,3500);
        Assert(repeat.NewDecisionRequest?.TableStage=="search","toast returns to bar for actual duel");
        b=new RecordingNativeGameBridge();
        sup=new InProcessNativeSupervisor(b,()=>now);
        sup.UpdateConfig(cfg);
        Tick(preview);
        Assert(Tick(preview,8100).Status==AutopilotStatusId.Degraded &&
            !b.Calls.Any(c=>c.Op=="SelectAndConfirmActor"),"Cold-start selection needs independent approval and cannot hang");
    }

    public static void L6ToastMemory()
    {
        // 05:14 #2131–2137. Only the weak source expires. The script,
        // context, choice owner, stool, selection command and actor are live.
        const string root="CS_Serach_ConfirmFinishSearch";
        var m=FragmentImage(true);
        m.Memory.WriteSegment(m.Memory.ModuleBase+0x891BB08UL,BitConverter.GetBytes(20));
        void Obj(ulong i,ulong p,string type)
        {
            int name=(int)(i*52+420);
            m.Name(name,type);
            m.Put(0x103008+24*i,p); m.Put(0x103010+24*i,777);
            m.Put(p+12,i); m.Put(p+16,p+0x800); m.Put(p+0x818,(ulong)name);
        }
        Obj(5,0x170000,"BCS_SearchModeSubsystem");
        Obj(6,0x171000,"BP_Player_Search_C");
        Obj(7,0x172000,"UINavPCComponent");
        Obj(8,0x173000,"BCS_PlayerController");
        Obj(9,0x116000,"BCS_SaveGame");
        Obj(10,0x174000,"CBS_ScriptSubsystem");
        Obj(11,0x175000,"CBS_ScriptInstance");
        Obj(12,0x176000,"CBS_ScriptAsset");
        Obj(13,0x177000,"BCS_ChobiCommand_WaitSelectGlass");
        Obj(14,0x178000,"BCS_ActorSelectionSubsystem");
        Obj(15,0x179000,"BP_Glass_C");
        Obj(16,0x17A000,"BCS_DrinkDataAsset");
        Obj(17,0x17B000,"BCS_ChobiContext");
        Obj(18,0x17C000,"BP_InteractObjectReward_C");
        Obj(19,0x17D000,"BCS_RewardEffect_RunChobiScript");
        m.Name(1500,root); m.Name(1560,"BCS_SearchModeCharacter");m.Name(1600,"BCS_Glass");
        m.Name(1650,"/Game/Bacchus/EventScript/Search/"+root);
        m.Name(1720,"CS_Battle_Win"); m.Name(1750,"CS_Search_FamRoomDoor");
        m.Name(1790,"BCS_ChobiCommand_HideSubLevel");
        m.Put(0x171840,0x190000);m.Put(0x190018,1560);
        m.Put(0x179840,0x191000);m.Put(0x191018,1600);
        m.Put(0x170060,777UL<<32|6);m.Byte(0x17105D,0x10);m.Byte(0x170070,1);
        m.Put(0x1720E8,0x173000);m.Put(0x1732F8,0x171000);
        m.Put(0x1700C0,0x17C000);m.Byte(0x17C2A8,13);m.Byte(0x170212,1);
        m.Put(0x17C378,0x183000);m.Put(0x17C380,1);m.Put(0x183000,0x17D000);
        m.Put(0x17D068,1650);m.Put(0x17D070,1500);
        m.Put(0x174050,0x180000);m.Put(0x174058,1);m.Put(0x180000,0x175000);
        m.Put(0x1750C0,0x17B000);m.Put(0x1750C8,0x177000);m.Put(0x176018,1500);
        const ulong source=777UL<<32|12;
        m.Put(0x1750D0,source);
        m.Put(0x178068,0x181000);m.Put(0x178070,1);m.Put(0x1780B0,1);m.Byte(0x1780FA,1);
        m.Put(0x181000,0x179000);m.Put(0x181030,uint.MaxValue);
        m.Put(0x1770A8,0x178000);m.Put(0x1770B8,0x182000);m.Put(0x1770C0,1);m.Put(0x182000,0x179000);
        m.Put(0x1792E0,0x17A000);m.Put(0x17A034,10);m.Byte(0x1792B0,1);
        using var reader=new Ue5MemoryReader(m.Memory){TableH3=true};
        StoryFrame Read()=>reader.TryReadAutopilotSnapshot()?.Story??throw new Exception(reader.ReadStage);
        var first=Read();
        Assert(first is {ToastProbe:"id_only",Registered:[{Label:"1"}],Scripts:[{Asset:root,SourceProof:null}]},
            $"Exact actor and ID without visible FText: {first} {first.ToastProbe} {first.Scripts.Single()}");
        m.Put(0x177818,1790);
        Assert(Read().Scripts is [{Asset:root,Command:"BCS_ChobiCommand_HideSubLevel"}],"Live origin before fade");
        m.Put(0x177818,13*52+420);
        m.Put(0x103010+24*12,778);
        Assert(Read() is {ToastProbe:"id_only",Scripts:[{Asset:root,SourceProof:"continuous_expired"}]},
            "Expired source survives an unchanged current invocation");
        m.Put(0x1750D0,0);
        Assert(Read().Scripts is [{Asset:root,SourceProof:"continuous_cleared"}],"Explicitly cleared source");
        m.Put(0x17A034,40);
        Assert(Read() is {ToastProbe:"unverified_drink",Registered:[{Label:null}]},"No ending glass substitution");
        m.Put(0x17A034,10);m.Put(0x1770A8,0);
        Assert(Read().ToastProbe=="unbound_selection","Reject a different selection subsystem");
        m.Put(0x1770A8,0x178000);m.Put(0x1770C0,2);
        Assert(Read().ToastProbe=="unverified_candidate","Require exactly one bound glass");
        m.Put(0x1770C0,1);m.Put(0x103010+24*11,779);
        Assert(Read().Scripts is [{Asset:"?"}],"A recycled instance cannot inherit the source");
        m.Put(0x103010+24*11,777);m.Put(0x103010+24*12,777);m.Put(0x1750D0,source);
        Read();m.Put(0x1750D0,778UL<<32|12);
        Assert(Read().Scripts is [{Asset:"?"}],"Changed weak generation is a conflict");
        m.Put(0x1750D0,source);Read();m.Put(0x174058,0);Read();m.Put(0x174058,1);m.Put(0x1750D0,0);
        Assert(Read().Scripts is [{Asset:"?"}],"No reuse after a gap");
        m.Put(0x1750D0,source);Read();m.Put(0x1750D0,0);m.Put(0x1750C0,0x176000);
        Assert(Read().Scripts is [{Asset:"?"}],"Changed context clears proof");
        m.Put(0x1750C0,0x17B000);m.Put(0x103010+24*11,0);m.Put(0x1750D0,source);Read();m.Put(0x1750D0,0);
        Assert(Read().ToastProbe=="id_only","Zero serial requires the independently bound stool effect");
        m.Put(0x17D070,1750);
        Assert(Read().Scripts is [{Asset:"?"}],"A changed stool script must invalidate the zero-serial fallback");
        m.Put(0x103010+24*11,777);
        foreach(var entry in new[]{(1720,"CS_Battle_Win"),(1750,"CS_Search_FamRoomDoor")})
        {
            m.Put(0x176018,(ulong)entry.Item1);m.Put(0x1750D0,source);Read();m.Put(0x1750D0,0);
            Assert(Read().Scripts.Single().Asset==entry.Item2,"Preserve verified battle and room roots only");
            m.Put(0x174058,2);Read();m.Put(0x174058,1);
            Assert(Read().Scripts.Single().Asset=="?","Competing invocation revokes the root");
        }
    }

    public static void L6Lifecycle()
    {
        DateTime now = DateTime.UtcNow;
        var b = new RecordingNativeGameBridge();
        var sup = new InProcessNativeSupervisor(b, () => now);
        var cfg = new AutopilotRuntimeConfig { BridgeMode = "solver_autopilot", AllowAutopilotInput = true, TimeDilation = 3 };
        Assert(!cfg.CoinAim, "release and missing handshake flag default to no aim");
        sup.UpdateConfig(cfg);
        var coin = new CoinFlipQteHandle(0xC101, 0xF101, 0x3A4, 8, true, 0);
        var spin = MakeSnap(turn: 2, focus: MakeFocus(false), waitingAnim:true,
            handles:MakeHandles(directorAsc:0xD100, coinFlipQte:coin));
        void Tick(LiveSnapshot frame, int ms)
        {
            now = now.AddMilliseconds(ms);
            sup.TickWithDirtyFlags(frame, 0, NativeDirtyFlags.CoinFlip);
        }
        Tick(spin, 0);
        Assert(!b.Calls.Any(c => c.Op is "ArmCoinFlipSnipe" or "SendNextInputEvent"), "no intro press");
        Tick(spin, 1200);
        Tick(spin, 3000);
        Assert(b.Calls.Count(c => c.Op == "SendNextInputEvent") == 1 &&
            b.LastArmedSnipe == null, "ordinary QTE one press with no targeting");
        Tick(MakeSnap(), 250);
        Tick(spin, 250);
        Tick(spin, 1200);
        Assert(b.Calls.Count(c => c.Op == "SendNextInputEvent") == 2, "rearm on next QTE");
        var run = new BridgeSession.RunCompletion();
        var st = new StoryFrame(false,false,false,0,[],[],[],[],[],[]);
        var play = MakeSnap() with {Story=st};
        var loss = play with {PlayerBusted=true, Phase="round_settling"};
        var bar = play with {Phase="bar_exploration", InMatch=false};
        var over = loss with {Story = st with {Scripts=[new("CS_Battle_GameOver","BCS_ChobiCommand_ShowEnding",71,80)],RunEndings=[1]}};
        var trip = bar with {Story = st with {Scripts=[new("CS_EVENT_END05_00","BCS_ChobiCommand_WaitNext",72,81)],
            RunEndings=[5],NextOwner=72}};
        Assert(run.Observe(over)==null && run.Observe(play)==null, "ignore pre-attach endings");
        Assert(run.Observe(loss)==null && run.Observe(bar)==null && run.Ending==0, "failed round can continue");
        Assert(run.Observe(bar with {Story=st with {RunEndings=[1,5]}})==null, "past achievement alone");
        Assert(run.Observe(play)==null && run.Observe(trip)==null, "clear stale loss after resuming");
        Assert(run.Observe(loss)==null && run.Observe(bar)==null && run.Observe(trip with {
            Story=trip.Story! with { Challenge=true }})==null, "no challenge credit");
        Assert(JsonSerializer.Serialize(run.Observe(trip)).Contains("run_lost") && run.Ending==5 &&
            run.Observe(trip)==null,"only verified trip, once");
        Assert(run.Observe(play)==null && run.Observe(loss)==null &&
            JsonSerializer.Serialize(run.Observe(over)).Contains("run_lost") && run.Ending==1 &&
            run.Observe(over)==null,"only verified game over, once");
        L6TerminalEvidence();
    }

    private static void L6TerminalEvidence()
    {
        const string battle = "CS_Battle_Win", door = "CS_Search_DoorToBar";
        foreach (var (id, asset) in new[] {
            (1,"CS_Battle_GameOver"), (5,"CS_EVENT_END05_00"), (5,door),
            (9,"CS_EVENT_END09_00"), (10,"CS_EVENT_END10_00"), (9,battle), (10,battle) })
        {
            bool win = id is 9 or 10;
            var st = new StoryFrame(false,false,false,2,[],[],[],[],[],[]);
            var play = MakeSnap() with {GameLevel=win ? 4 : 3, Round=12, Story=st};
            var settle = play with {Phase="round_settling",PlayerBusted=!win,FemmeBusted=win,
                NativeHandles=MakeHandles(activeStateClass:win ? "GA_MainGameState_BustBartender_C" : "GA_MainGameState_BustPlayer_C"),
                Story=st with {Scripts=asset == battle ? [new(battle,"BCS_ChobiCommand_WaitSelectGlass",68,80)] : []}};
            var cmd = new StoryCommand(asset,"BCS_ChobiCommand_WaitNext",71,80);
            var pre = play with {InMatch=false,Phase="unknown",Story=st with {Scripts=[cmd],NextOwner=71},
                Exploration=asset==door ? new BarExplorationSnapshot(false,0,0,3,[]) : null,
                NativeHandles=MakeHandles() with {SearchPlayerPossessed=asset==door}};
            var awarded = pre.Story! with {RunEndings=[2,id]};
            var end = pre with {Story=awarded};
            string growth = id==10 ? "ShowGrowthScreenLeftOnly" : "ShowGrowthScreen";
            LiveSnapshot Step(string name) => end with {Story=awarded with {
                Scripts=[cmd with { Command="BCS_ChobiCommand_"+name }] }};
            BridgeSession.RunCompletion Pending()
            {
                var run = new BridgeSession.RunCompletion();
                Assert(run.Observe(play)==null && run.Observe(settle)==null && run.Observe(pre)==null &&
                    run.Ending==0, $"END{id} {asset} pre-award wait");
                return run;
            }

            foreach (string name in new[]{"ShowEnding","WaitNext","HideEnding",growth})
            {
                var run=Pending();
                var screen=Step(name);
                var notice=JsonSerializer.SerializeToElement(run.Observe(screen));
                Assert(notice.ValueKind==JsonValueKind.Object &&
                    notice.GetProperty("kind").GetString()==(win ? "run_cleared" : "run_lost") &&
                    notice.GetProperty("endingId").GetInt32()==id && notice.GetProperty("round").GetInt32()==12 &&
                    notice.GetProperty("gameLevel").GetInt32()==play.GameLevel && notice.GetProperty("script").GetString()==asset &&
                    run.Observe(screen)==null && run.Ending==id && run.CurrentEnding==id, $"END{id} {asset} {name} once");
            }
            int other = id switch { 9=>10, 10=>9, 1=>5, _=>1 };
            var conflict = cmd with {Asset=win ? $"CS_EVENT_END{other:00}_00" : "CS_Battle_GameOver",Instance=90};
            var final = Step(growth);
            var late = new BridgeSession.RunCompletion();
            var oldPage = settle with {Story=final.Story! with {RunEndings=[]}};
            Assert(late.Observe(oldPage)==null && late.Observe(final)==null && late.Ending==0,
                $"END{id} {asset} attachment on an old growth screen cannot establish this round");
            if (asset == battle)
            {
                var afterAward=Pending();
                Assert(afterAward.Observe(settle with {Story=settle.Story! with {RunEndings=[id]}})==null &&
                    afterAward.Nested==NestedStory.None && afterAward.Ending==0,
                    "a recorded award cannot re-enable a stale final glass menu");
            }
            foreach (var bad in new[] {
                final with {Story=final.Story! with {RunEndings=[]}},
                final with {Story=final.Story! with {RunEndings=[other]}},
                final with {Story=final.Story! with {RunEndings=[id,other]}},
                end with {Story=awarded with {RunEndings=[id,id]}},
                end with {Story=awarded with {RunEndings=[0,id]}},
                end with {Story=awarded with {RunEndings=[id,other],Scripts=[cmd,conflict]}},
                end with {Story=awarded with {Scripts=[cmd,conflict]}},
                end with {Story=awarded with {Scripts=[cmd,cmd]}},
                end with {Story=awarded with {Scripts=[cmd with {Ptr=0}]}},
                end with {Story=awarded with {Scripts=[cmd with {Instance=0}]}},
                end with {Story=awarded with {Scripts=[cmd with {Instance=90}]}},
                end with {Story=awarded with {NextOwner=99}},
                end with {Story=awarded with {Challenge=true}},
                end with {ProcessFound=false}, end with {Round=13}, end with {GameLevel=2},
                Step("Dialogue"), Step(id==10 ? "ShowGrowthScreen" : "ShowGrowthScreenLeftOnly")
            })
            {
                var run=Pending();
                Assert(run.Observe(bad)==null && run.Ending==0 && run.CurrentEnding==0,
                    $"END{id} {asset} requires one matching award, presentation and live owner");
            }
            foreach (var boundary in new[]{play,pre with {Round=13},pre with {GameLevel=2},
                pre with {UiFocus=MakeFocus(false,activeWidget:"WB_Title_C")}})
            {
                var run=Pending();
                Assert(run.Observe(boundary)==null && run.Observe(end)==null && run.Ending==0,
                    $"END{id} {asset} cannot resume a stale settlement");
            }
            var delayed=Pending();
            Assert(delayed.Observe(pre with {Story=null})==null &&
                delayed.Observe(pre with {Story=awarded with {Scripts=[]}})==null &&
                delayed.Observe(final)!=null && delayed.Ending==id,
                "a transition may hide the script before a fully corroborated later step");

            var credited=Pending();
            Assert(credited.Observe(end)!=null && credited.Observe(final with {
                Story=final.Story! with {RunEndings=[]}})==null && credited.CurrentEnding==id,
                "same verified presentation can finish after saving clears the run list");
            Assert(credited.Observe(final with {Story=final.Story! with {RunEndings=[other]}})==null &&
                credited.CurrentEnding==0 && credited.Observe(final with {Story=final.Story! with {
                    Scripts=[final.Story.Scripts[0] with {Instance=90}]}})==null && credited.CurrentEnding==0 &&
                credited.Ending==id,"an old credit cannot authorize a conflicting page or a new owner");
        }
    }
}
