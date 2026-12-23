using System;
using System.Linq;
using Dgr.Ue5Probe;
using Dgr.Ue5Probe.Actuator;

namespace Dgr.Solver.Tests;

internal static partial class InProcessNativeTests
{
    public static void L6BattleMovie()
    {
        var now=DateTime.UtcNow;
        var bridge=new RecordingNativeGameBridge();
        var supervisor=new InProcessNativeSupervisor(bridge,()=>now);
        var clip=new BattleMovie(0x8111,0x8222,"trick",true,false);
        var h=MakeHandles(topWidget:0,handLeft:0,handRight:0,activeStateClass:"GA_MainGameState_SelectTrickCard_C")
            with { BattleMovie=clip };
        var snap=MakeSnap(handles:h,focus:MakeFocus(),waitingAnim:true);
        void Tick(LiveSnapshot s){now=now.AddSeconds(1); supervisor.Tick(s,0);}
        int Clicks()=>bridge.Calls.Count(c=>c.Op=="RequestBattleMovieSkip");
        supervisor.UpdateConfig(H3);
        Tick(snap);
        supervisor.UpdateConfig(H3 with { EnableBattleSkip=true });
        foreach(var no in new[]{h with{BattleMovie=clip with{Available=false}},
            h with{BattleMovie=clip with{Kind="fam_movie"}},h with{BattleMovie=clip with{Pressed=true}},
            h with{BattleMovie=clip with{Button=0}}, h with{TopUINavWidgetPtr=11}, h with{CoinFlipAbilityActive=true},
            h with{ActiveMainGameStateClass="GA_MainGameState_SuggestChangeRules_C"}})
            Tick(snap with{NativeHandles=no});
        Tick(snap with{UiFocus=MakeFocus(dialogueWaitingNext:true)});
        Assert(Clicks()==0,"Only opt-in, authorized and available table movie");
        Tick(snap);Tick(snap);
        Assert(Clicks()==1,"One request per current movie");
        Tick(snap with{NativeHandles=h with{BattleMovie=clip with {Owner=0x8112,Button=0x8223}}});
        Assert(Clicks()==2,"Another authorized movie in the same turn");
        var m=FragmentImage(true);
        const ulong owner=0x174000,button=0x176000,inner=0x178000,weak=777UL<<32|9;
        ulong module=m.Memory.ModuleBase;
        m.Memory.WriteSegment(module+0x891BB08UL,BitConverter.GetBytes(20));
        m.Memory.WriteSegment(module+0x89A1348UL,BitConverter.GetBytes(0x17A000UL));
        void Obj(ulong i,ulong ptr,string type)
        {
            // Keep mock names clear of fields at 1450–1900 and the object
            // array at 0x103000 (name indices starting at 2048).
            int name=(int)(i*52+(i<20?420UL:1750UL));
            m.Name(name,type);
            m.Put(0x103008+24*i,ptr); m.Put(0x103010+24*i,777);
            m.Put(ptr+12,i); m.Put(ptr+16,ptr+0x800); m.Put(ptr+0x818,(ulong)name);
        }
        void Field(ulong link,ulong field,int name,string text,ulong offset)
        {
            m.Name(name,text);m.Put(link,field);m.Put(field+0x20,(ulong)name);m.Put(field+0x44,offset);
        }
        void Map(ulong map,ulong slots,ulong key,ulong value)
        {
            m.Put(map,slots);m.Put(map+8,1);m.Put(map+0x10,1);m.Put(map+0x28,1);
            m.Put(slots,key);m.Put(slots+8,value);
        }
        Obj(5,0x170000,"GA_MainGameState_SelectTrickCard_C");
        Obj(6,0x171000,"Function");
        Obj(7,0x172000,"UINavPCComponent");
        Obj(8,0x173000,"BCS_PlayerController");
        Obj(9,owner,"WB_MainGame_RunSkill_C");
        Obj(10,0x175000,"WidgetTree");
        Obj(11,button,"WB_Common_SkipButton_C");
        Obj(12,0x177000,"WidgetTree");
        Obj(13,inner,"Button");
        Obj(14,0x179000,"BCS_SkillItemDataAsset");
        Obj(15,0x17A000,"GameEngine");
        Obj(16,0x17C000,"GameViewportSubsystem");
        Obj(17,0x17D000,"World");
        Obj(18,0x17E000,"BCS_ChobiFullscreenFlipbookSubsystem");
        Obj(19,0x17F000,"BCS_FullscreenFlipbookWidget");
        m.Put(0x1720E8,0x173000);
        m.Put(0x140088,0x180000);m.Put(0x140090,1);m.Put(0x180000,0x170000);
        m.Put(0x170010,0x151000);m.Byte(0x17049D,1);m.Put(0x151290,0x171000);
        m.Name(1450,"ExecuteUbergraph_GA_MainGameState_SelectTrickCard");
        m.Put(0x171018,1450);m.Put(0x171020,0x151000);
        Field(0x151050,0x190000,1500,"UberGraphFrame",0x500);
        Field(0x171050,0x190100,1550,"CallFunc_Create_ReturnValue",0x20);
        Field(0x190118,0x190200,1600,"K2Node_CustomEvent_SkillItemData",0x28);
        m.Put(0x170500,0x181000);m.Put(0x181020,owner);m.Put(0x181028,0x179000);m.Put(0x179034,9);
        Field(0x191050,0x190300,1650,"WidgetTree",0x200);
        Field(0x190318,0x190400,1700,"bIsEnabled",0xD0);
        Field(0x190418,0x190500,1750,"Visibility",0xD8);
        m.Name(1800,"SkipButton");m.Put(button+0x18,1800);m.Put(inner+0x18,1800);
        foreach (ulong ptr in new[]{owner,button,inner})
        {
            m.Put(ptr+0x840,0x191000);m.Byte(ptr+0xD0,1);
            m.Put(ptr+0x118,0x192000);m.Put(ptr+0x120,0x192100);
        }
        m.Byte(0x192031,1);m.Put(0x192108,2);m.Byte(owner+0xD9,0x20);
        m.Put(owner+0x200,0x175000);m.Put(0x175020,owner);m.Put(button+0x20,0x175000);
        m.Put(button+0x200,0x177000);m.Put(0x177020,button);m.Put(inner+0x20,0x177000);
        m.Put(owner+0x348,button);m.Put(button+0x358,inner);
        m.Byte(button+0x710,1);m.Byte(button+0x713,1);m.Byte(button+0x714,1);
        m.Put(button+0x330,0x193000);m.Put(button+0x338,1);
        m.Put(0x193000,0x194000);m.Put(0x193008,4);
        m.Put(0x194018,weak);m.Put(0x194020,module+0x4E7CDF0UL);
        m.Put(0x17C020,0x17A000);
        Map(0x17B2D0,0x195000,0x17C800,0x17C000);
        Map(0x17C060,0x196000,weak,0);
        m.Put(0x196058,0x192000);m.Put(0x196060,0x192100);
        using var reader=new Ue5MemoryReader(m.Memory);
        BattleMovie? Read()=>reader.TryReadAutopilotSnapshot()?.NativeHandles?.BattleMovie;
        void Denied(string kind)
        {
            var result=Read();
            Assert(result is {Available:false} && result.Kind==kind,$"Expected {kind}, got {result} {reader.ReadStage}");
        }
        Assert(Read()==null,"Movie probe is opt-in");
        reader.NativeBattleSkip=true;
        var first=Read();
        Assert(first is {Owner:owner,Button:button,Available:true,Kind:"trick",Pressed:false,Focused:false},
            $"Active instance with a live bound skip button: {first} {reader.ReadStage}");
        m.Byte(button+0x711,1);
        Assert(Read() is {Available:true,Focused:true},"Focus is independent from eligibility");
        m.Byte(button+0x712,1);
        Assert(Read() is {Available:false,Pressed:true},"Do not repeat a held skip");
        m.Byte(button+0x712,0);
        foreach (ulong off in new[]{0x710UL,0x713UL,0x714UL})
        {m.Byte(button+off,0);Denied("trick_disabled");m.Byte(button+off,1);}
        m.Byte(owner+0x490,1);Denied("trick_ended");m.Byte(owner+0x490,0);
        m.Byte(button+0x328,1);Denied("trick_binding");m.Byte(button+0x328,0);
        m.Put(0x175020,button);Denied("trick_binding");m.Put(0x175020,owner);
        m.Byte(inner+0xD0,0);Denied("trick_inner_hidden");m.Byte(inner+0xD0,1);
        m.Byte(button+0xD8,3);Denied("trick_button_hidden");m.Byte(button+0xD8,4);
        m.Byte(inner+0xD8,4);Denied("trick_inner_hidden");m.Byte(inner+0xD8,0);
        m.Byte(0x192031,2);Denied("trick_hidden");m.Byte(0x192031,1);
        m.Put(0x194018,weak+(1UL<<32));Denied("trick_listener");m.Put(0x194018,weak);
        m.Put(0x194020,module+1);Denied("trick_listener");m.Put(0x194020,module+0x4E7CDF0UL);
        m.Put(0x196000,weak+(1UL<<32));Denied("trick_offscreen");m.Put(0x196000,weak);
        m.Byte(0x17C070,0);Denied("trick_offscreen");m.Byte(0x17C070,1);
        m.Byte(owner+0xD9,0);Denied("trick_detached");m.Byte(owner+0xD9,0x20);
        m.Put(0x196060,0);Denied("trick_content");m.Put(0x196060,0x192100);
        m.Put(0x179034,8);Denied("trick_card");m.Put(0x179034,9);
        m.Byte(0x140028,2);Denied("ambiguous_ability");m.Byte(0x140028,1);
        m.Put(0x140090,0);Denied("ambiguous_ability");m.Put(0x140090,1);
        Assert(Read() is {Available:true},"Recovered real binding");
        m.Name(1850,"GA_MainGameState_SuggestChangeRules_C");m.Put(0x151018,1850);
        Denied("fam_unverified");
        m.Put(0x110020,0x17D000);m.Put(0x17E020,0x17D000);
        Map(0x17D9F0,0x197000,0x17E800,0x17E000);
        m.Put(0x17E050,0x17F000);m.Put(0x17E11C,1);m.Byte(0x17E121,1);
        Denied("fam_flipbook");

        // A prayer movie and a coin QTE may expose the very same button.
        // Require the purchase command, media asset and both callbacks.
        const ulong instance=0x1A0000, command=0x1A1000, media=0x1A2000, package=0x1A3000;
        m.Memory.WriteSegment(module+0x891BB08UL,BitConverter.GetBytes(24));
        Obj(20,instance,"CBS_ScriptInstance"); Obj(21,command,"BCS_ChobiCommand_PlaySkillMovie");
        Obj(22,media,"FileMediaSource"); Obj(23,package,"Package");
        m.Put(instance+0xC8,command); m.Put(command+0x30,777UL<<32|20);
        m.Put(command+0xC0,owner); m.Put(command+0xC8,0x321);
        Field(owner+0x850,0x19A000,2000,"Media Source",0x4D8);
        m.Name(3200,"T_PLAYER_PRAY_SOUL_A"); m.Name(3300,"/Game/Bacchus/Movie/Player/T_PLAYER_PRAY_SOUL_A");
        m.Put(owner+0x4D8,media); m.Put(media+0x18,3200); m.Put(media+0x20,package); m.Put(package+0x18,3300);
        m.Put(owner+0x328,0x19B000); m.Put(owner+0x330,1);
        m.Put(0x19B000,0x19C000); m.Put(0x19B008,3);
        m.Put(0x19C010,0x321); m.Put(0x19C018,777UL<<32|21); m.Put(0x19C020,module+0x4D82410);
        var award=new StoryCommand("CS_Search_AcquireSoul","BCS_ChobiCommand_PlaySkillMovie",command,instance);
        var prayer=reader.ReadSoulMovie(award);
        Assert(prayer is {Kind:"soul",Available:true} && prayer.Owner==owner && prayer.Button==button,
            "purchase requires both command and movie bindings "+prayer.Kind);
        foreach(var other in new[]{award with {Asset="CS_Search_GetKey_Gold"},award with {Ptr=instance},
            award with {Instance=command},award with {Command="BCS_ChobiCommand_WaitChoice"}})
            Assert(!reader.ReadSoulMovie(other).Available,"other scene");
        foreach (var address in new[]{command+0xD0,command+0xD1,command+0xD2,command+0x90,owner+0x340,
            owner+0x398,owner+0x490,button+0x712,button+0x328})
        {
            m.Byte(address,1);
            Assert(!reader.ReadSoulMovie(award).Available,"no early, late, competing or held movie");
            m.Byte(address,0);
        }
        foreach(var (p,old) in new (ulong,ulong)[]{(instance+0xC8,command),(command+0xC0,owner),
            (command+0xC8,0x321),(command+0x30,777UL<<32|20),(0x19C010,0x321),
            (0x19C018,777UL<<32|21),(0x19C020,module+0x4D82410),(media+0x18,3200),(package+0x18,3300),
            (0x194020,module+0x4E7CDF0),(owner+0x330,1)})
        {
            m.Put(p,0); Assert(!reader.ReadSoulMovie(award).Available,"no stale binding or other media"); m.Put(p,old);
        }
        Assert(reader.ReadSoulMovie(award).Available,"prayer movie binding restored");
    }
}
