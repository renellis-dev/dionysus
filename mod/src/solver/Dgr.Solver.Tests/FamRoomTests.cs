using System;
using System.Linq;
using System.Text.Json;
using Dgr.Solver.Model;
using Dgr.Ue5Probe;
using Dgr.Ue5Probe.Actuator;

namespace Dgr.Solver.Tests;

internal static partial class InProcessNativeTests
{
    public static void L6FamRoom()
    {
        var now=DateTime.UtcNow;
        var native=new RecordingNativeGameBridge();
        var cfg=new AutopilotRuntimeConfig {BridgeMode="solver_autopilot", AllowAutopilotInput=true,
            TargetEnding="none", TableH3=true, RouteH3=true, EnableVisualRescue=false};
        var sup=new InProcessNativeSupervisor(native,()=>now);
        sup.UpdateConfig(cfg);
        var h=MakeHandles(topWidget:0,handLeft:0,handRight:0,activeSpots:[2,26,13]) with {SearchPlayerPossessed=true};
        var room=new FamRoomEvidence(41,42,false,true,false,0,false,true,500,true,false);
        var bar=new BarExplorationSnapshot(true,2,2,3,[],RadarEnabled:true,FamInRoom:true);
        var scene=new StoryFrame(false,false,false,1,[],[],[],[],[],[]) {Room=room};
        var outside=MakeSnap(phase:"bar_exploration",handles:h,focus:MakeFocus(false),exploration:bar) with {
            GameLevel=3,Round=8,Story=scene,Progress=new TableProgress(5,140,0,1,1,true,false,0,0,false,false,[],[])};
        var inside=outside with {Story=scene with {Room=room with {PlayerInside=true,FamInside=false,
            Morning=true,HasTip=true,Nights=1,Door=600}}, Exploration=bar with {FamInRoom=false,
            OneNightCount=1,LustSoulUnlocked=true}};
        var returned=inside with {Story=scene with {Room=inside.Story!.Room! with {PlayerInside=false,Morning=false,Door=0}}};
        LiveSnapshot Menu(LiveSnapshot frame,bool enter)
        {
            string[] texts=enter ? ["准备好了","还没","进入房间"] : ["返回酒吧","继续留在这里"];
            return frame with {Story=frame.Story! with {Room=frame.Story.Room! with {MenuBound=true,Focused=false},
                Scripts=[new(enter?"CS_Search_FamRoomDoor":"CS_Search_FamRoomExit","BCS_ChobiCommand_WaitChoice",99,72)
                    {ChoiceBound=true}]},
                UiFocus=MakeFocus(false,activeWidget:"WB_ChoiseSimple_C",choiceCount:texts.Length,choiceTexts:texts),
                NativeHandles=h with {InteractingSpotId=enter?2:26, CurrentInteractingObjectPtr=frame.Story.Room.Door,
                    TopUINavWidgetPtr=0x2100,ChoiceButtonCompPtrs=enter?[111,112,113]:[211,212]}};
        }
        void Fresh()
        {
            native=new RecordingNativeGameBridge();
            sup=new InProcessNativeSupervisor(native,()=>now);
            sup.UpdateConfig(cfg);
        }
        SupervisorTickOutput Tick(LiveSnapshot frame, int ms=220)
        {
            now=now.AddMilliseconds(ms);
            return sup.Tick(frame,0);
        }
        string[] Doors() => native.Calls.Where(c=>c.Op=="InteractSearchSpot").Select(c=>c.Detail.Split(':')[1]).ToArray();
        string[] Clicks() => native.Calls.Where(c=>c.Op=="ClickUINavComponent").Select(c=>c.Detail.Split('>')[1]).ToArray();
        var menu=Menu(outside,true);
        Tick(outside); Tick(outside,3000);
        Assert(Doors().SequenceEqual(["2"]),"Visit starts at the verified outer door before shopping");
        Tick(menu with {UiFocus=menu.UiFocus! with {WaitingInputCooldown=true}});
        Tick(menu with {NativeHandles=menu.NativeHandles! with {ChoiceButtonCompPtrs=[111,111,113]}});
        Tick(menu with {Story=menu.Story! with {Scripts=[new("CS_EVENT_120_00","BCS_ChobiCommand_WaitChoice",99)]}});
        Tick(menu with {Story=menu.Story! with {Room=room with {MenuBound=false}}});
        var doorChoice=menu.Story!.Scripts.Single();
        Tick(menu with {Story=menu.Story with {Scripts=[doorChoice with {ChoiceBound=false}]}});
        Tick(menu with {Story=menu.Story with {Scripts=[doorChoice with {Instance=0}]}});
        Assert(Clicks().Length==0,"Wait for the correct command, distinct bound components and input gate");
        var sent=Tick(menu);
        Assert(sent.ExecutedKeySummary?.Contains("visit:enter")==true && sent.TableDispatch==null &&
            BridgeSession.NativeActionEvents(menu,sent).Single().ToString()!.Contains("visit:enter"),"Independent visit receipt");
        Tick(menu); Tick(menu,1600);
        Assert(Clicks().SequenceEqual(["0x71"]),"The current menu cannot be clicked twice");
        var wait=outside with {Story=scene with {NextOwner=76,
            Scripts=[new("CS_Search_FamRoomDoor","BCS_ChobiCommand_WaitNext",77)]},
            UiFocus=MakeFocus(false,dialogueWaitingNext:true,dialogueReqId:412)};
        Tick(wait);
        Assert(!native.Calls.Any(c=>c.Op=="DialogueNext"),"Wrong WaitNext owner");
        Tick(wait with {Story=wait.Story! with {NextOwner=77}});
        Assert(native.Calls.Count(c=>c.Op=="DialogueNext")==1,"Explicit nested E090 WaitNext");
        Tick(inside with {Story=inside.Story! with {Room=inside.Story.Room! with {HasTip=null}}});
        Tick(inside with {Story=inside.Story! with {Room=inside.Story.Room! with {Focused=false}}});
        Assert(Doors().Length==1,"Do not leave without the actual tip, night and correct-side focus");
        Tick(inside); Tick(Menu(inside,false)); Tick(Menu(inside,false));
        Assert(Doors().SequenceEqual(["2","26"]) && Clicks().SequenceEqual(["0x71","0xD3"]),"Return via the inside door once");
        Tick(returned with {Story=returned.Story! with {Room=returned.Story.Room! with {Morning=true}}});
        Tick(returned);
        Assert(native.Calls.Count(c=>c.Detail.Contains("visit verified"))==1,"Only credit after morning talk cleared");
        Tick(returned);
        var request=Tick(returned,3000).NewDecisionRequest!;
        Assert(request?.TableStage=="search" && request.LegalActions.Single().ActionId=="search:spot_13" &&
            sup.ReceiveTableReply(request.TurnToken,"search:spot_13",null),"Resume H3 with ordinary bar options");
        Tick(returned);
        Assert(Doors().SequenceEqual(["2","26","13"]),"Normal seat dispatch after verified return");

        // Continuation 7e8a02bb: a selector left enabled after loading a
        // win checkpoint sits behind the first visit's tutorial, before
        // the game grants the tip or records the night.
        var show=new StoryCommand("CS_Search_FamRoomDoor","BCS_ChobiCommand_ShowTutorial",77,72)
            {SourceProof="continuous_expired"};
        var tutorial=outside with {
            UiFocus=MakeFocus(true,activeWidget:"WB_TutorialDialog_C",dialogueVisible:true,
                dialogueReqId:9) with {FocusedButtonText="OK"},
            NativeHandles=h with {InteractingSpotId=2, CurrentInteractingObjectPtr=room.Door,
                TopUINavWidgetPtr=0x2100, InfoOkButtonPtr=0x3200, InfoReady=true,EmptyResumeSelector=true},
            Story=scene with {Scripts=[show]}
        };
        var tu=tutorial.UiFocus!;
        var th=tutorial.NativeHandles!;
        Fresh(); Tick(tutorial);
        Assert(Clicks().Length==0,"No tutorial exception without a visit");
        Tick(outside); Tick(outside,3000); Tick(menu);
        foreach (var bad in new[] {
            tutorial with {Round=9}, tutorial with {GameLevel=4},
            tutorial with {NativeHandles=th with {EmptyResumeSelector=false}},
            tutorial with {NativeHandles=th with {InteractingSpotId=26}},
            tutorial with {NativeHandles=th with {PlayerActorPtr=22}},
            tutorial with {NativeHandles=th with {CurrentInteractingObjectPtr=25}},
            tutorial with {NativeHandles=th with {InfoOkButtonPtr=0}},
            tutorial with {NativeHandles=th with {InfoReady=false}},
            tutorial with {UiFocus=tu with {SelectedCupSlot=1}},
            tutorial with {UiFocus=tu with {FocusedButtonText="取消"}},
            tutorial with {UiFocus=tu with {DialogueWaitingForNext=true}},
            tutorial with {UiFocus=tu with {ActiveSubWidgetClass="WB_ChoiseSimple_C"}},
            tutorial with {Story=tutorial.Story! with {Room=room with {Save=22}}},
            tutorial with {Story=tutorial.Story! with {Room=room with {HasTip=true}}},
            tutorial with {Story=scene with {Scripts=[show,show]}},
            tutorial with {Story=scene with {Scripts=[show with {Asset="CS_EVENT_120_00"}]}},
            tutorial with {Story=scene with {Scripts=[show with {Command="BCS_ChobiCommand_WaitChoice"}]}}
        }) Tick(bad);
        Assert(Clicks().SequenceEqual(["0x71"]),"Require a bound, empty-selector first visit");
        Tick(tutorial); Tick(tutorial with {NativeHandles=th with {InfoConfirmed=true}},3000);
        Tick(tutorial,3000);
        Assert(Clicks().SequenceEqual(["0x71","0x3200"]),"One first-night tutorial OK after official continue");
        // The first tutorial closes BEFORE the night is recorded. The next
        // ShowTutorial (memo) still belongs to the outer-door interaction
        // while the verified door on the current side is now the exit.
        var granted=inside with {Progress=outside.Progress! with {Tip=true}};
        var fade=granted with {Story=granted.Story! with {Scripts=[show with {Command="CBS_Command_Wait"}]}};
        Tick(fade); Tick(fade);
        var memo=granted with {Story=granted.Story! with {Scripts=[show with {Ptr=98}]},
            UiFocus=tu with {DialogueRequestId=10},
            NativeHandles=th with {TopUINavWidgetPtr=0x2300, InfoOkButtonPtr=0x3700}};
        var night=memo.Story!.Room!;
        foreach(var invalid in new[] {
            memo with {Progress=outside.Progress},
            memo with {Story=memo.Story with {Room=night with {Door=room.Door}}},
            memo with {Story=memo.Story with {Room=night with {Morning=false}}},
            memo with {Story=memo.Story with {Room=night with {SafeHistory=false}}},
            memo with {Story=memo.Story with {Room=night with {Nights=2}}},
            memo with {Story=memo.Story with {Room=night with {HasTip=false}}},
            memo with {Story=memo.Story with {Room=night with {PlayerInside=false}}}
        }) Tick(invalid);
        Assert(Clicks().Length==2,"No memo on an unproved or repeated night");
        Tick(memo);
        Assert(Clicks().SequenceEqual(["0x71","0x3200","0x3700"]),"The morning memo has a separately bound OK");

        // A surviving Battle_Win line must not become part of Approach. The
        // search pawn and radar can exist before the script requests Next.
        Fresh();
        var tail=outside with {Story=scene with {
            Scripts=[new("CS_Battle_Win","BCS_ChobiCommand_Dialogue",81,82)]}};
        Tick(tail);
        var quiet=Tick(tail,3100);
        Assert(quiet.NewDecisionRequest==null && quiet.RoomWalk==null && Doors().Length==0,
            "no shopping, movement or door choice during a victory command");
        Tick(tail with {UiFocus=MakeFocus(false,dialogueVisible:true,dialogueWaitingNext:true,dialogueReqId:444),
            Story=tail.Story! with {NextOwner=81}});
        Assert(native.Calls.Count(c=>c.Op=="DialogueNext")==1,
            "late victory Next remains with ordinary dialogue handling");
        Tick(outside); Tick(outside,3100);
        Assert(Doors().SequenceEqual(["2"]),"door starts after the winning script exits");

        var promoted=outside with {Story=scene with {LevelAdvanced=true}};
        Fresh(); Tick(promoted); Tick(promoted,3000); Tick(Menu(promoted,true));
        Assert(Doors().SequenceEqual(["2"]) && Clicks().SequenceEqual(["0x71"]),
            "Historical level change cannot suppress the first idle third-chapter visit");
        foreach (var pending in new[] {
            promoted with {Progress=null}, promoted with {Progress=outside.Progress! with {Wins=0}},
            promoted with {Exploration=bar with {GameLevel=2}},
            promoted with {Story=promoted.Story! with {DirectorEvent=true}},
            promoted with {Story=promoted.Story! with {NextOwner=27}},
            promoted with {Story=promoted.Story! with {Scripts=[new("CS_Search_DoorToBar","Wait",42)]}}
        }) {
            Fresh(); Tick(pending); Tick(pending,3000);
            Assert(Doors().Length==0 && Clicks().Length==0,"No visit while the new chapter is unverified or busy");
        }
        Fresh();
        var recalled=promoted with {GameLevel=4,Exploration=bar with {GameLevel=4}};
        Tick(recalled); Tick(recalled,3000); Tick(Menu(recalled,true));
        Assert(Doors().SequenceEqual(["2"]) && Clicks().SequenceEqual(["0x6F"]),
            "Chapter four recalls only, even on the first win after promotion");

        string[] both=["KEY_GOLD","KEY_SILVER"];
        var third=outside with {Story=scene with {Wins=3,Keys=both},Progress=outside.Progress! with {Wins=3,Keys=both}};
        Fresh(); Tick(third); Tick(third,3000); Tick(Menu(third,true));
        Assert(Clicks().SequenceEqual(["0x71"]),"E110_01 may send Fam to the room after returning both keys");
        Fresh(); Tick(third); Tick(third,3000);
        Tick(Menu(third with {Story=third.Story! with {Keys=["KEY_SILVER"]}},true));
        Assert(Clicks().SequenceEqual(["0x6F"]),"Third-win return must be complete on the actual menu");

        foreach(var f in new[]{room with {SafeHistory=false},room with {HasTip=true},room with {Nights=2},
            room with {Nights=null},room with {HasTip=null}})
        {
            Fresh();
            Tick(outside); Tick(outside,3000);
            var result=Tick(Menu(outside with {Story=scene with {Room=f}},true));
            Assert(result.ExecutedKeySummary?.Contains("visit:recall")==true && Clicks().SequenceEqual(["0x6F"]),
                "Unsafe or unreadable visit can only recall, even if evidence changed during the menu");
        }
        Fresh();
        var fourth=outside with {GameLevel=4,Exploration=bar with {GameLevel=4}};
        Tick(fourth); Tick(fourth,3000); Tick(Menu(fourth,true));
        Assert(Clicks().SequenceEqual(["0x6F"]),"No overnight visit in chapter four");
        Fresh();
        var back=outside with {Story=scene with {Room=room with {Focused=false}}};
        Tick(back); Tick(back,3000);
        Assert(Tick(back,21000).Status==AutopilotStatusId.Degraded && Doors().Length==0,"No remote door without game focus");
        Fresh(); native.ReturnTrue=false;
        Tick(outside);
        Assert(Tick(outside,3000).Status==AutopilotStatusId.Degraded && Clicks().Length==0,"Do not bypass native refusal");
        Fresh(); Tick(outside); Tick(outside,3000);
        Assert(Tick(menu with {UiFocus=menu.UiFocus! with {ChoiceTexts=["进入房间","还没","准备好了"]}}).Status==
            AutopilotStatusId.Degraded && Clicks().Length==0,"Do not infer an index on an unexpected layout");
        Fresh(); Tick(outside); Tick(outside,3000); sup.ToggleEmergencyStop(); Tick(menu);
        Assert(Clicks().Length==0,"Stop wins over visit");

        var motion=new RoomMotion(new(0,0,95,-90,0,0,0,0,0,280),new(-222.8,-298.7,117,30));
        var moving=back with {Story=scene with {Room=back.Story!.Room! with {Motion=motion}}};
        Fresh();
        Tick(moving);
        Assert(Tick(moving,3000).RoomWalk==null,"A route alone cannot authorize position telemetry");
        Fresh();
        sup.UpdateConfig(cfg with { EnableRoomWalk=true, TimeDilation=3 });
        Tick(moving);
        var signal=Tick(moving,3000).RoomWalk;
        Assert(signal is {Spot:2,Phase:"Approach",Motion.Pose.Yaw:-90} && sup.AppliedTimeDilation==1 &&
            Doors().Length==0,"Opt-in approach pose at 1x without walking or interacting remotely");
        var feed=new BridgeSession.RoomWalkFeed();
        var open=feed.Next(signal,500,9000)!;
        var payload=JsonSerializer.SerializeToElement(open.Payload(),new JsonSerializerOptions(JsonSerializerDefaults.Web));
        Assert(payload.GetProperty("kind").GetString()=="room_walk" && payload.GetProperty("active").GetBoolean() &&
            payload.GetProperty("seq").GetInt64()==1 && payload.GetProperty("sampleMs").GetInt64()==9000 &&
            payload.GetProperty("pose").GetProperty("walkSpeed").GetDouble()==280 &&
            payload.GetProperty("door").GetProperty("yaw").GetDouble()==30 && !payload.ToString().Contains("save"),
            "Pose-only public event without save or game object handles");
        Assert(feed.Next(signal,540,9040)==null && feed.Next(signal,600,9100)?.Seq==2 &&
            feed.Next(null,615,9115) is {Walk:null,Seq:3} && !feed.Current(open) && feed.Next(null,699,9199)==null,
            "Throttle positions but immediately supersede them once, without repeating the stop");
        Assert(feed.Next(signal,701,9201)?.Seq==4 && feed.Next(null,920,9420,true)==null &&
            feed.Next(null,921,9421,true) is {Walk:null,Seq:5},"Expire even if native ticks cease");
        Assert(Tick(moving with {NativeHandles=h with {HandCardsWidgetPtr=9}}).RoomWalk==null &&
            Tick(moving with {UiFocus=MakeFocus(true)}).RoomWalk==null &&
            Tick(moving with {Story=moving.Story! with {Scripts=[new("CS_EVENT_120_00","WaitChoice")]}}).RoomWalk==null,
            "No walking authorization with a hand, selection or script");
        for(int i=1;i<=5;i++)
        {
            var forward=moving with {Story=scene with {Room=moving.Story!.Room! with {
                Motion=motion with {Pose=motion.Pose with {Y=-i*15}}}}};
            Assert(Tick(forward,15000).RoomWalk!=null,"Visible movement extends the quiet deadline");
        }
        var expired=Tick(moving,15000);
        Assert(expired.RoomWalk==null && expired.Status==AutopilotStatusId.Degraded,"Absolute 90-second limit");
        Fresh(); sup.UpdateConfig(cfg with {EnableRoomWalk=true});
        Tick(moving); Tick(moving,3000);
        Assert(Tick(outside).RoomWalk==null && Doors().Length==0,"Revoke movement before interacting");
        Assert(Tick(outside,300).RoomWalk==null && Doors().SequenceEqual(["2"]),"Require a fresh focused sample");
        Tick(menu);
        var turning=inside with {Story=inside.Story! with {Room=inside.Story.Room! with {Focused=false, Motion=motion}}};
        Assert(Tick(turning).RoomWalk is {Spot:26,Phase:"Entered"},"Verified first night permits return motion");
        sup.NotifyHumanTakeover("manual");
        Assert(Tick(turning).RoomWalk==null,"Takeover revokes motion");
    }

    public static void L6FamRoomMemory()
    {
        var m=FragmentImage(true);
        m.Memory.WriteSegment(m.Memory.ModuleBase+0x891BB08UL,BitConverter.GetBytes(17));
        void Obj(ulong i, ulong p, string type)
        {
            int name=(int)(i*60+400);
            m.Name(name,type);
            m.Put(0x103008+24*i,p); m.Put(0x103010+24*i,777);
            m.Put(p+12,i); m.Put(p+16,p+0x800); m.Put(p+0x818,(ulong)name);
        }
        Obj(5,0x170000,"BCS_SearchModeSubsystem");
        Obj(6,0x171000,"BP_Player_Search_C");
        m.Name(1620,"BCS_SearchModeCharacter"); m.Put(0x171840,0x191000); m.Put(0x191018,1620);
        Obj(7,0x172000,"UINavPCComponent");
        Obj(8,0x173000,"BCS_PlayerController");
        Obj(9,0x116000,"BCS_SaveGame");
        Obj(10,0x174000,"BCS_MainGameRuleDataAsset");
        Obj(11,0x175000,"BP_InteractObjectReward_C");
        Obj(12,0x176000,"BCS_RewardEffect_RunChobiScript");
        Obj(13,0x192000,"CBS_ScriptSubsystem");
        Obj(14,0x193000,"CharacterMovementComponent");
        Obj(15,0x194000,"SceneComponent");
        Obj(16,0x195000,"SceneComponent");
        m.Put(0x170060,777UL<<32|6); m.Byte(0x17105D,0x10); m.Byte(0x170070,1);
        m.Put(0x1720E8,0x173000); m.Put(0x1732F8,0x171000);
        m.Byte(0x11125C,1); m.Byte(0x1161B1,1); m.Put(0x1161B4,0);
        m.Put(0x1112D0,0x174000); m.Put(0x1742B4,3);
        m.Put(0x1700B0,0x177000); m.Put(0x1700B8,1); m.Put(0x177000,0x175000);
        m.Byte(0x1752A8,2); m.Byte(0x1752E0,1); m.Byte(0x1752E9,1); m.Byte(0x175370,1);
        m.Put(0x175378,0x177008); m.Put(0x175380,1); m.Put(0x177008,0x176000);
        m.Name(1400,"/Game/Bacchus/EventScript/Search/FamRoom/CS_Search_FamRoomDoor");
        m.Name(1500,"CS_Search_FamRoomDoor"); m.Name(1560,"LustSoul");
        m.Put(0x176068,1400); m.Put(0x176070,1500);
        using var reader=new Ue5MemoryReader(m.Memory){TableH3=true};
        FamRoomEvidence? Read() => reader.TryReadAutopilotSnapshot()?.Story?.Room;
        var first=Read();
        Assert(first is {SafeHistory:true, HasTip:false,Nights:0,Door:0x175000,Focused:true,FamInside:true},
            $"Verified door, player side and live save {first} {reader.ReadStage}");
        void Prop(ulong head, ulong field, int name, string text, ulong offset)
        {
            m.Name(name,text); m.Put(head,field); m.Put(field+0x20,(ulong)name); m.Put(field+0x44,offset);
        }
        Prop(0x171850,0x196000,1660,"CharacterMovement",0x500);
        Prop(0x173850,0x196100,1700,"ControlRotation",0x320);
        Prop(0x193850,0x196200,1740,"Velocity",0x100);
        Prop(0x196218,0x196300,1780,"MaxWalkSpeed",0x250);
        Prop(0x196318,0x196400,1820,"MovementMode",0x260);
        m.Put(0x171500,0x193000); m.Put(0x1711B8,0x194000); m.Put(0x1751B8,0x195000);
        void Double(ulong p, double d) => m.Put(p,BitConverter.DoubleToUInt64Bits(d));
        Double(0x194220,95); Double(0x195208,1); Double(0x195210,-222.8);
        Double(0x195218,-298.7); Double(0x195220,117); Double(0x173328,270); Double(0x193100,3); Double(0x193108,4);
        m.Put(0x193250,BitConverter.SingleToUInt32Bits(280)); m.Byte(0x193260,1);
        m.Byte(0x1752E9,0); Assert(Read()?.Motion==null,"No location read without explicit enablement");
        reader.NativeRoomWalk=true;
        Assert(Read()?.Motion is {Pose:{Z:95,Yaw:-90,Speed:5,WalkSpeed:280}, Door:{X:-222.8,Yaw:0}},
            "Read real transforms, control rotation, reflected movement speed and velocity");
        Double(0x173328,double.NaN); Assert(Read()?.Motion==null,"Reject non-finite camera");
        Double(0x173328,270); m.Byte(0x1752E9,1);
        Assert(Read()?.Motion==null,"Suppress pose once the door has focus");
        m.Byte(0x175371,1); Assert(Read()?.Door==0,"Never spend a search on a room action"); m.Byte(0x175371,0);
        m.Put(0x176070,1400); Assert(Read()?.Door==0,"Wrong soft script path"); m.Put(0x176070,1500);
        m.Put(0x111260,2); Assert(Read()?.Nights==null,"Reject stale save mirror"); m.Put(0x111260,0);
        m.Put(0x1161B4,uint.MaxValue); Assert(Read()?.Nights==null,"Negative save counter is unknown"); m.Put(0x1161B4,0);
        m.Put(0x1742B4,1); Assert(Read()?.SafeHistory==false,"Changed threshold"); m.Put(0x1742B4,3);
        m.Put(0x116158,0x177018); m.Put(0x116160,1UL<<32|1); m.Put(0x177018,2);
        Assert(Read()?.SafeHistory==false,"Wrapped counter and previous overnight ending"); m.Put(0x116160,0);
        m.Put(0x116188,1UL<<32|1);
        Assert(Read()?.HasTip==null,"Missing tip table cannot authorize a first night");
        m.Put(0x116180,0x177020); m.Put(0x177020,1560);
        Assert(Read()?.HasTip==true,"Persistent tip read independently of night count");
        m.Byte(0x11125C,0); m.Byte(0x1161B1,0); m.Byte(0x170211,1);
        Assert(reader.TryReadAutopilotSnapshot()?.Exploration?.FamInRoom==false,"Documents-read bit cannot summon a door");
    }
}
