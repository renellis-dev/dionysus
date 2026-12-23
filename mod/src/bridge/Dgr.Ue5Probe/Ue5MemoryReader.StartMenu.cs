using System;
using System.Linq;

namespace Dgr.Ue5Probe;

public sealed partial class Ue5MemoryReader
{
    private ulong _startMenuOwner;
    // On Continue, bSelectionEnabled can be the subsystem's default true
    // while there is no actor for it to select. Require a pristine empty
    // registry and no selection, hover or default target on this very frame.
    internal static bool EmptySelection(int? slots,int? bits,int? free,byte[]? focus) =>
        slots==0 && bits==0 && free==0 && focus is {Length:24} && focus.All(x=>x==0);
    private bool EmptyResumedSelection(ulong selection)
    {
        if (!IsLiveNonGarbageUObject(selection) || ReadClassName(selection)!="BCS_ActorSelectionSubsystem" ||
            ReadBytes(selection+(ulong)_off.ActorSelEnabledOffset,1) is not [1] ||
            _off.ActorSelHoveredActorOffset!=_off.ActorSelSelectedActorOffset+8 ||
            _off.ActorSelDefaultActorOffset!=_off.ActorSelSelectedActorOffset+16) return false;
        ulong map=selection+(ulong)_off.ActorSelRegisteredActorsOffset;
        return EmptySelection(ReadOptionalInt32(map+8),ReadOptionalInt32(map+0x28),ReadOptionalInt32(map+0x34),
            ReadBytes(selection+(ulong)_off.ActorSelSelectedActorOffset,24));
    }
    internal static string PromptKind(string? text)
    {
        string? whole=text?.Replace("\r","").Replace("\n","").Replace(" ","").Trim();
        return whole switch
        {
            "要覆盖当前存档吗？（等级和硬币数值将会保留）" or "SYS_05BTN_TTL_080" => "overwrite",
            "是否跳过过场，直到开始首场对决？" or "SYS_CONTINUE_EVE_SKIP" => "skip",
            _=>"unknown"
        };
    }
    // Do not call TryReadSnapshot here. It can run the solver at the first rack.
    // The strict reader flag only enables checked weak references / script lookup.
    // This pre-welcome probe has no supervisor, actuator or input lease.
    internal object? ReadStartMenu(int seq)
    {
        if (_checkingAutopilot || FemmeView || (!IsAttached && !TryAttach(out _))) return null;
        var previousFailure=_failedField;
        ulong previousOwner=_nextOwner;
        _checkingAutopilot=true;
        _failedField=null;
        try { return ReadStartMenuFields(seq); }
        finally
        {
            _checkingAutopilot=false;
            _failedField=previousFailure;
            _nextOwner=previousOwner;
        }
    }

    private object? ReadStartMenuFields(int seq)
    {
        var ms=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        bool Live(ulong p,string cls)=>IsLiveNonGarbageUObject(p) && ReadClassName(p)==cls;
        if (!Live(_cachedUINavPc,"UINavPCComponent") ||
            !Live(_cachedProgress,"BCS_PlayerProgressSubsystem") ||
            !Live(_cachedDirector,"BCS_MainGameSubsystem") ||
            ((DateTime.UtcNow-_lastOptionalScanUtc).TotalMilliseconds>=2500 &&
                (!Live(_cachedSearch,"BCS_SearchModeSubsystem") ||
                 !Live(_cachedScripts,"CBS_ScriptSubsystem") ||
                 !Live(_cachedDialogue,"BCS_DialogueSubsystem") ||
                 !Live(_cachedActorSelection,"BCS_ActorSelectionSubsystem"))))
        {
            ScanKeySingletons();
            _lastOptionalScanUtc=DateTime.UtcNow;
        }
        if (!Live(_cachedUINavPc,"UINavPCComponent")) return null;
        bool? Flag(ulong address)=>ReadBytes(address,1) switch { [0]=>false, [1]=>true, _=>null };
        ulong Field(ulong p, string name)
        {
            if (!IsLiveNonGarbageUObject(p)) return 0;
            int off=FindPropertyOffsetByName(p,name);
            if (off<=0 || off>=0x2000) return 0;
            ulong v=ReadUInt64(p+(ulong)off);
            return IsLiveNonGarbageUObject(v) ? v : 0;
        }
        byte? ByteField(ulong p, string name)
        {
            if (!IsLiveNonGarbageUObject(p)) return null;
            int off=FindPropertyOffsetByName(p,name);
            return off>0 && off<0x2000 && ReadBytes(p+(ulong)off,1) is [var b] ? b : null;
        }
        string? Text(ulong widget)
        {
            if (!IsLiveNonGarbageUObject(widget)) return null;
            int off=FindPropertyOffsetByName(widget,"Text");
            if (off<=0 || off>0x2000) return null;
            string? str=ReadFTextSafe(widget+(ulong)off)?.Trim();
            return str is {Length:>0 and <180} ? str : null;
        }
        ulong root=ReadUInt64(_cachedUINavPc+(ulong)_off.UINavActiveWidgetOffset,"Menu.Root");
        ulong sub=ReadUInt64(_cachedUINavPc+(ulong)_off.UINavActiveSubWidgetOffset,"Menu.Sub");
        ulong top=sub!=0?sub:root;
        if (_failedField!=null || (root!=0 && !IsLiveNonGarbageUObject(root)) ||
            (top!=0 && !IsLiveNonGarbageUObject(top))) return null;
        bool allowSelect=Flag(_cachedUINavPc+(ulong)_off.UINavAllowSelectOffset)==true;
        bool allowDirectional=Flag(_cachedUINavPc+(ulong)_off.UINavAllowDirectionalOffset)==true;
        bool cooldown=Flag(_cachedUINavPc+(ulong)_off.UINavWaitingCooldownOffset)!=false;
        string? rootClass=root!=0?ReadClassName(root):null;
        string screen=top!=0 ? ReadClassName(top)??"?" : "none";
        ulong progress=Live(_cachedProgress,"BCS_PlayerProgressSubsystem")?_cachedProgress:0;
        ulong director=Live(_cachedDirector,"BCS_MainGameSubsystem")?_cachedDirector:0;
        ulong search=Live(_cachedSearch,"BCS_SearchModeSubsystem")?_cachedSearch:0;
        ulong pc=ReadUInt64(_cachedUINavPc+(ulong)_off.UINavPcOffset);
        ulong pawn=ReadSearchPlayer(search);
        bool possessed=Live(pawn,"BP_Player_Search_C") && IsLiveNonGarbageUObject(pc) &&
            IsObjectSubclassOf(pc,"BCS_PlayerController") &&
            ReadUInt64(pc+(ulong)_off.ControllerCharacterOffset)==pawn;
        ulong Status(int slot)
        {
            if (director==0) return 0;
            ulong actor=ReadUInt64(director+(ulong)slot);
            if (!IsLiveNonGarbageUObject(actor)) return 0;
            ulong status=ReadUInt64(actor+(ulong)_off.DrinkerStatusComponentOffset);
            return IsLiveNonGarbageUObject(status)?status:0;
        }
        ulong player=Status(_off.DirectorPlayerOffset), fam=Status(_off.DirectorBartenderOffset);
        bool table=!possessed && player!=0 && fam!=0 &&
            Flag(director+(ulong)_off.DirectorIsEventSceneOffset)==false;
        bool firstTurn=table && ReadOptionalInt32(director+(ulong)_off.DirectorCurrentTurnOffset)==0 &&
            Flag(player+(ulong)_off.StatusBustedOffset)==false && Flag(fam+(ulong)_off.StatusBustedOffset)==false;
        var deck=firstTurn?ReadPointerTArray(director+(ulong)_off.DirectorDrinkDeckOffset,8):Array.Empty<ulong>();
        bool inMatch=table && (deck.Length>0 || !firstTurn);
        string phase=firstTurn?"bottle_rack_setup":table?"unknown":"bar_exploration";
        ulong cur=top!=0?ReadUInt64(top+(ulong)_off.UINavWidgetCurrentCompOffset):0;
        bool menu=screen is "WB_Title_C" or "WB_Setting_Confirm_C" or "WB_DifficultySelect_C";
        bool current=cur!=0 && IsLiveNonGarbageUObject(cur) && IsObjectSubclassOf(cur,"UINavComponent");
        string? button=null, prompt=null, request=null, label=null, focusName=null, focusClass=null;
        byte? difficulty=null;
        bool titleOwner=false;
        if (menu)
        {
            if (screen=="WB_Title_C" && root==top && !inMatch) _startMenuOwner=top;
            if (screen!="WB_Title_C" && IsLiveNonGarbageUObject(_startMenuOwner) &&
                ReadClassName(_startMenuOwner)=="WB_Title_C" &&
                ResolveWeak(ReadUInt64(_startMenuOwner+0x528),"Menu.OpenDialog")==top)
            {
                titleOwner=true;
                request=ReadFNameString(_startMenuOwner+0x530);
            }
            if (current)
            {
                focusName=ReadObjectName(cur);
                focusClass=ReadClassName(cur);
                label=ReadFTextSafe(cur+(ulong)_off.UINavCompTextOffset) is { Length: >0 and <80 } text ? text.Trim() : null;
                string[] names=screen switch
                {
                    "WB_Title_C"=>["Button_NewGame","Button_Continue","Button_DeleteSaveGame","Button_Exit",
                                    "Button_Challenge","Button_Setting"],
                    "WB_DifficultySelect_C"=>["Card_Normal","Card_Hard","YesButton","NoButton","OkButton"],
                    _=>["YesButton","NoButton"]
                };
                var match=names.Where(n=>{
                    ulong v=Field(top,n);
                    return v!=0 && (cur==v || cur==Field(v,"NavButton"));
                }).ToArray();
                if (match.Length==1) button=match[0];
            }
            if (screen=="WB_Setting_Confirm_C")
            {
                prompt=Text(Field(top,"MessageText"));
            }
            if (screen=="WB_DifficultySelect_C")
                difficulty=ByteField(top,"SelectedDifficulty");
        }
        bool unfocused=screen=="WB_Setting_Confirm_C" && cur==0 &&
            ReadBytes(top+(ulong)_off.UINavWidgetCurrentCompOffset,8) is { } cursor && BitConverter.ToUInt64(cursor)==0 &&
            ReadBytes(top+0x593,1) is [1];
        bool ready=(current || unfocused) && menu && !cooldown &&
            (screen=="WB_Title_C" || ReadBytes(top+0x5B9,1) is [0]) &&
            ReadBytes(top+(ulong)_off.UINavWidgetSelectedCompOffset,8) is { } bytes &&
            BitConverter.ToUInt64(bytes)==0 && ByteField(top,"Visibility") is 0 or 3 or 4 &&
            (unfocused || ByteField(cur,"Visibility") is 0 or 3 or 4) &&
            (FindPropertyOffsetByName(top,"LockInputAfterSelectSeconds")<=0 ||
                ReadBytes(top+0x519,1) is [0]);
        int? ProgressInt(int offset)=>progress==0?null:ReadOptionalInt32(progress+(ulong)offset);
        int? gameLevel=ProgressInt(_off.ProgressGameLevelOffset), round=ProgressInt(_off.ProgressRoundOffset);
        int? clearedRound=ProgressInt(0x270), wins=ProgressInt(_off.ProgressCurrentLevelWinCountOffset);
        bool hard=progress!=0 && Flag(progress+(ulong)_off.ProgressIsHardModeOffset)==true &&
            Flag(progress+(ulong)_off.ProgressIsChallengeSaveFlagOffset)==false;
        bool fullRack=screen=="WB_Choise_C" && rootClass=="WB_Choise_C" && hard && firstTurn &&
            deck.Length==3 && deck.All(p=>IsLiveNonGarbageUObject(p) && IsObjectSubclassOf(p,"BCS_DrinkDataAsset")) &&
            ReadActiveMainGameAbilities(ReadUInt64(director+(ulong)_off.DirectorActorOffset),
                ReadUInt64(director+(ulong)_off.DirectorPlayerOffset)).ActiveMainGameStateClass=="GA_MainGameState_PlayDrinkToBoard_C";
        bool rack=fullRack && gameLevel==1 && round==1;

        // Ordinary title continuation has no confirmation dialog. Require the live
        // normal save to agree with the selected, enabled, exactly bound button.
        ulong save=hard?ReadUInt64(progress+(ulong)_off.ProgressSaveDataOffset):0;
        bool normalSave=IsLiveNonGarbageUObject(save) && IsObjectSubclassOf(save,"BCS_SaveGame") &&
            ReadBytes(progress+(ulong)_off.ProgressNormalSaveDataOffset,8) is { } normal &&
            (BitConverter.ToUInt64(normal)==0 || BitConverter.ToUInt64(normal)==save) &&
            ReadOptionalInt32(save+0x28)==19 && ReadBytes(save+0x1D8,1) is [1];
        int? savedLevel=normalSave?ReadOptionalInt32(save+0x30):null;
        int? savedClearedRound=normalSave?ReadOptionalInt32(save+0x2C):null;
        int? savedWins=normalSave?ReadOptionalInt32(save+0x34):null;
        bool? savedSearch=normalSave?Flag(save+0x280):null;
        bool? savedWin=savedSearch==true?Flag(save+0x281):null;
        bool? savedBarDrinkUsed=savedSearch==true?Flag(save+0x2C9):null;
        ulong resumeButton=screen=="WB_Title_C" && root==top ? Field(top,"Button_Continue"):0;
        bool continueEnabled=normalSave && !inMatch && !possessed && ready &&
            Live(resumeButton,"WB_UINavButton_UseImage_C") && IsRuleChangeEnabled(resumeButton) &&
            ByteField(resumeButton,"Visibility") is 0 or 3 or 4;
        bool continueBound=continueEnabled && cur==resumeButton && button=="Button_Continue" &&
            focusName==button && label is "继续游戏" or "SYS_05BTN_TTL_010";

        // The search pawn can coexist with both drinkers. Do not infer control
        // from the map, a lingering pawn, a visible subtitle or a bare round number.
        bool? barDrinkUsed=possessed?Flag(search+(ulong)_off.SearchBarDrinkUsedOffset):null;
        bool? playerInRoom=possessed?Flag(search+(ulong)_off.SearchPlayerInFamRoomOffset):null;
        bool? winSearch=possessed?Flag(search+(ulong)_off.SearchIsWonOffset):null;
        bool? searchResumed=possessed?Flag(search+0x1F0):null;
        int? scripts=Live(_cachedScripts,"CBS_ScriptSubsystem")?ReadOptionalInt32(_cachedScripts+0x58):null;
        bool waitingGlass=scripts is >0 and <=32 && ReadPointerTArray(_cachedScripts+0x50,32).Any(i=>
            IsLiveNonGarbageUObject(i) && IsObjectSubclassOf(i,"CBS_ScriptInstance") &&
            Live(ReadUInt64(i+0xC8),"BCS_ChobiCommand_WaitSelectGlass"));
        bool inherited=normalSave && gameLevel is >=1 and <=4 && round is >1 &&
            clearedRound is >0 && wins is >=0 && savedLevel==gameLevel && savedWins==wins &&
            savedClearedRound==clearedRound && ReadBytes(progress+0x198,2) is [0,0] &&
            !cooldown && !waitingGlass && Live(_cachedDialogue,"BCS_DialogueSubsystem") &&
            !ReadDialogueWaitingForNext(_cachedDialogue+(ulong)_off.DialogueWaitingForNextSetOffset);
        ulong movement=possessed?Field(pawn,"CharacterMovement"):0;
        bool walking=IsLiveNonGarbageUObject(movement) && IsObjectSubclassOf(movement,"CharacterMovementComponent") &&
            ByteField(movement,"MovementMode") is 1 or 2;
        bool emptySelector=possessed && searchResumed==true && EmptyResumedSelection(_cachedActorSelection);
        bool searchReady=inherited && possessed && walking && top==0 && scripts==0 &&
            searchResumed==true && playerInRoom==false && winSearch.HasValue &&
            round==(winSearch==true?clearedRound:clearedRound+1) && barDrinkUsed.HasValue &&
            Live(_cachedActorSelection,"BCS_ActorSelectionSubsystem") &&
            (Flag(_cachedActorSelection+(ulong)_off.ActorSelEnabledOffset)==false || emptySelector) &&
            Flag(search+(ulong)_off.SearchIsEventSceneOffset)==false &&
            ReadUInt64(search+(ulong)_off.SearchCurrentInteractingObjectOffset,"Menu.Interaction")==0;
        bool rackReady=inherited && fullRack && round==clearedRound+1 && current && allowSelect &&
            ReadBytes(top+(ulong)_off.UINavWidgetSelectedCompOffset,8) is { } pressed && BitConverter.ToUInt64(pressed)==0;
        string? resumeKind=searchReady?"search":rackReady?"rack":null;
        bool resumeReady=resumeKind!=null && _failedField==null;
        return new {type="menu_state",seq,sampleMs=ms,screen,button,focusName,focusClass,label,prompt,request,
            titleOwner,unfocused,promptKind=PromptKind(prompt),
            difficulty,ready,hard,rack,inMatch,phase,root=rootClass,allowSelect,allowDirectional,cooldown,
            gameLevel,round,clearedRound,wins,continueEnabled,continueBound,normalSave,
            savedLevel,savedClearedRound,savedWins,savedSearch,savedWin,savedBarDrinkUsed,
            resumeKind,resumeReady,possessed,walking,searchResumed,winSearch,playerInRoom,barDrinkUsed,
            scripts,waitingGlass,emptySelector};
    }
}
