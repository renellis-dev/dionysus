using System;
using System.Collections.Generic;

namespace Dgr.Ue5Probe;

public sealed partial class Ue5MemoryReader
{
    // 1.0.2.3104, game thread only. A cinematic being active is not
    // evidence that a physical Skip button exists or is available.
    private const string TrickAbility = "GA_MainGameState_SelectTrickCard_C";
    private const string RuleAbility = "GA_MainGameState_SuggestChangeRules_C";
    private const string TrickMovieClass = "WB_MainGame_RunSkill_C";
    private const string SkipButtonClass = "WB_Common_SkipButton_C";

    private bool MovieObject(ulong p, string name) =>
        IsLiveNonGarbageUObject(p) && ReadClassName(p) == name &&
        ReadOptionalInt32(p + (ulong)_off.UObjectFlagsOffset) is int flags && (flags & 0x10) == 0;
    private ulong MovieOuter(ulong obj) => ReadUInt64(obj + (ulong)_off.UObjectOuterOffset);

    // Bound by the number of allocated slots in two small UE maps. Never
    // scan GUObjectArray for a widget, inspect detached UI, or use the CDO.
    private IEnumerable<ulong> MovieMap(ulong map, int stride)
    {
        if (ReadOptionalInt32(map+8) is not (>0 and <=256) ||
            ReadBytes(map,0x38) is not { } head) yield break;
        int n = BitConverter.ToInt32(head,8), free = BitConverter.ToInt32(head,0x34);
        ulong slots = BitConverter.ToUInt64(head), bits = BitConverter.ToUInt64(head,0x20);
        if (n is <1 or >256 || !IsLikelyUserPtr(slots) || free<0 || free>=n ||
            BitConverter.ToInt32(head,0x28)!=n) yield break;
        if (bits==0 && n<=128) bits=map+0x10;
        if (!IsLikelyUserPtr(bits) || ReadBytes(bits,(n+7)/8) is not { } mask) yield break;
        int used=0;
        for (int i=0;i<n;i++) if ((mask[i/8] & (1<<(i%8)))!=0) used++;
        if (used!=n-free) yield break;
        for (int i=0;i<n;i++)
            if ((mask[i/8] & (1<<(i%8)))!=0) yield return slots+(ulong)(i*stride);
    }

    private ulong MovieSubsystem(ulong outer, ulong collectionOffset, string type)
    {
        if (!IsLiveNonGarbageUObject(outer)) return 0;
        ulong result = 0;
        // FSubsystemCollectionBase::GetSubsystemInternal 2F072E0, 27474A0.
        foreach (ulong entry in MovieMap(outer+collectionOffset+8,0x18))
        {
            ulong cls = ReadUInt64(entry);
            if (!IsLikelyUserPtr(cls) || ReadObjectName(cls)!=type) continue;
            ulong obj = ReadUInt64(entry+8);
            if (result!=0 || !MovieObject(obj,type) || MovieOuter(obj)!=outer ||
                ReadUInt64(obj+(ulong)_off.UObjectClassOffset)!=cls) return 0;
            result=obj;
        }
        return result;
    }

    private bool MovieWeakMatches(ulong weak, ulong owner)
    {
        return (weak>>32)>0 && IsLiveNonGarbageUObject(owner,out ulong slot) &&
            ReadOptionalInt32(owner+(ulong)_off.UObjectInternalIndexOffset)==(int)weak &&
            ReadOptionalInt32(slot+16)==(int)(weak>>32);
    }

    private string? ViewportIssue(ulong owner)
    {
        // UWidget::IsInViewport 3D8B430 checks the registration bit and the
        // viewport's live TMap entry, not just a cached Slate object.
        if (ReadBytes(owner+0xD9,1) is not [var state] || (state & 0x20)==0) return "trick_detached";
        ulong engine = ReadUInt64(_moduleBase+0x89A1348);
        ulong viewport = MovieSubsystem(engine,0x12C8,"GameViewportSubsystem");
        if (viewport==0) return "trick_viewport";
        int found=0;
        foreach (var entry in MovieMap(viewport+0x60,0x78))
        {
            if (!MovieWeakMatches(ReadUInt64(entry),owner)) continue;
            // 3D148F2 returns the value at entry+8. 3D233E1 checks
            // its +50 content widget and +58 shared pointer control block.
            if (++found!=1 || !IsLikelyUserPtr(ReadUInt64(entry+0x58)) ||
                !LiveSlateReference(ReadUInt64(entry+0x60))) return "trick_content";
        }
        return found==1 ? null : "trick_offscreen";
    }

    private bool LiveSlateReference(ulong control) =>
        IsLikelyUserPtr(control) && ReadOptionalInt32(control+8) is >0;

    private bool MovieVisible(ulong w, bool leaf=false)
    {
        // 3D84BD0 first tries the wrapper and otherwise the content widget.
        // 3D8B70A tests actual Slate visibility, including self-hit-test-invisible.
        if (!TryReadBoolProperty(w,"bIsEnabled",out bool enabled) || !enabled) return false;
        int vis = FindPropertyOffsetByName(w,"Visibility");
        if (vis is <=0 or >=0x328 || ReadBytes(w+(ulong)vis,1) is not [var visibility] ||
            visibility!=0 && (leaf || visibility!=4)) return false;
        ulong slate = ReadUInt64(w+0x118);
        if (slate==0 || !LiveSlateReference(ReadUInt64(w+0x120)))
        {
            if (!LiveSlateReference(ReadUInt64(w+0x100))) return false;
            slate=ReadUInt64(w+0xF8);
        }
        return IsLikelyUserPtr(slate) && ReadBytes(slate+0x31,1) is [var flags] && (flags&0x19)!=0;
    }

    private bool MovieTreeContains(ulong parent, ulong child)
    {
        int offset=FindPropertyOffsetByName(parent,"WidgetTree");
        ulong tree=MovieOuter(child);
        return offset>0 && MovieObject(tree,"WidgetTree") && MovieOuter(tree)==parent &&
            ReadUInt64(parent+(ulong)offset)==tree;
    }

    private bool BoundSkipListener(ulong owner, ulong button)
    {
        // 4E7D59D–4E7D5D3 binds this RunSkill instance to the content
        // skip callback. A back/cancel listener on another widget is invalid.
        if (ReadOptionalInt32(button+0x338)!=1) return false;
        ulong entry=ReadUInt64(button+0x330);
        if (!IsLikelyUserPtr(entry) || ReadOptionalInt32(entry+8) is not (>0 and <=16)) return false;
        ulong listener=ReadUInt64(entry);
        return IsLikelyUserPtr(listener) && ReadUInt64(listener+0x20)==_moduleBase+0x4E7CDF0 &&
            MovieWeakMatches(ReadUInt64(listener+0x18),owner);
    }

    // UBlueprintGeneratedClass::UberGraphFunction is +290. Match numbered
    // FNames exactly. CallFunc_Create_ReturnValue_1 is a different frame.
    private (int Movie,int Card)? _movieFields;
    private ulong _movieFunction;
    private (int Movie,int Card)? MovieFields(ulong ability)
    {
        ulong cls=ReadUInt64(ability+(ulong)_off.UObjectClassOffset);
        ulong fn=ReadUInt64(cls+0x290);
        if (!MovieObject(fn,"Function") || MovieOuter(fn)!=cls ||
            ReadObjectName(fn)!="ExecuteUbergraph_GA_MainGameState_SelectTrickCard") return null;
        if (fn==_movieFunction && _movieFields!=null) return _movieFields;
        int movie=-1,card=-1;
        ulong field=ReadUInt64(fn+(ulong)_off.UStructChildPropertiesOffset);
        for(int i=0; i<256 && IsLikelyUserPtr(field);i++)
        {
            string name=ReadFNameString(field+(ulong)_off.FFieldNamePrivateOffset);
            if (name is "CallFunc_Create_ReturnValue" or "K2Node_CustomEvent_SkillItemData")
            {
                if (ReadOptionalInt32(field+(ulong)_off.FPropertyOffsetInternalOffset) is not int offset ||
                    offset<0 || offset>0x8000 || offset%8!=0) return null;
                if (name=="CallFunc_Create_ReturnValue") movie=offset;
                else card=offset;
            }
            if (movie>=0 && card>=0 && movie!=card)
            {
                _movieFunction=fn;
                _movieFields=(movie,card);
                return _movieFields;
            }
            field=ReadUInt64(field+(ulong)_off.FFieldNextOffset);
        }
        return null;
    }

    private BattleMovie ObserveFamMovie()
    {
        // CS_Battle_FamRule_CutIn uses #2 or #3. Both currently have
        // noninteractive native content. Never transfer RunSkill's authority.
        var world=MovieOuter(_cachedDirector);
        var flip=MovieSubsystem(world,0x9E8,"BCS_ChobiFullscreenFlipbookSubsystem");
        if (flip!=0 && ReadOptionalInt32(flip+0x11C) is >0 && ReadBytes(flip+0x121,1) is [1] &&
            MovieObject(ReadUInt64(flip+0x50),"BCS_FullscreenFlipbookWidget"))
            return new(0,0,"fam_flipbook",false,false);
        var film=MovieSubsystem(world,0x9E8,"BCS_ChobiFullscreenMovieSubsystem");
        if (film!=0 && ReadOptionalInt32(film+0xC4) is >0 &&
            ReadBytes(film+0xC8,2) is [1,_] or [_,1] && MovieObject(ReadUInt64(film+0x68),"BCS_FullscreenMovieWidget"))
            return new(0,0,"fam_movie",false,false);
        return new(0,0,"fam_unverified",false,false);
    }

    // CS_Search_AcquireSoul #9 is a non-interactive prayer animation. Other
    // uses of this same widget include coin QTEs, so its class alone is insufficient.
    internal BattleMovie ReadSoulMovie(StoryCommand story)
    {
        var denied=new BattleMovie(0,0,"soul_unverified",false,false);
        ulong cmd=story.Ptr, instance=story.Instance;
        if (story is not {Asset:"CS_Search_AcquireSoul",Command:"BCS_ChobiCommand_PlaySkillMovie"} ||
            !MovieObject(cmd,story.Command) || !MovieObject(instance,"CBS_ScriptInstance") ||
            ReadUInt64(instance+0xC8)!=cmd || !MovieWeakMatches(ReadUInt64(cmd+0x30),instance) ||
            ReadBytes(cmd+0x90,1) is not [0] || ReadBytes(cmd+0xD0,3) is not [0,0,0]) return denied;
        ulong owner=ReadUInt64(cmd+0xC0), handle=ReadUInt64(cmd+0xC8);
        if (!MovieObject(owner,TrickMovieClass) || handle==0 ||
            ReadBytes(owner+0x340,8) is not [0,0,0,0,0,0,0,0] ||
            ReadBytes(owner+0x398,8) is not [0,0,0,0,0,0,0,0] ||
            FindPropertyOffsetByName(owner,"Media Source")!=0x4D8) return denied;
        ulong source=ReadUInt64(owner+0x4D8);
        if (!MovieObject(source,"FileMediaSource") || ReadObjectName(source)!="T_PLAYER_PRAY_SOUL_A" ||
            ReadObjectName(MovieOuter(source))!="/Game/Bacchus/Movie/Player/T_PLAYER_PRAY_SOUL_A") return denied;
        // Only the live completion delegate installed at 4D82149. Its handle
        // and weak owner must match the command that owns this exact widget.
        ulong entry=ReadUInt64(owner+0x328);
        if (!IsLikelyUserPtr(entry) || ReadOptionalInt32(owner+0x330)!=1 ||
            ReadOptionalInt32(entry+8) is not (>0 and <=16)) return denied;
        ulong listener=ReadUInt64(entry);
        if (!IsLikelyUserPtr(listener) || ReadUInt64(listener+0x10)!=handle ||
            !MovieWeakMatches(ReadUInt64(listener+0x18),cmd) ||
            ReadUInt64(listener+0x20)!=_moduleBase+0x4D82410) return denied;
        var control=ReadMovieButton(owner);
        return control with { Kind=control.Available ? "soul" : "soul_" + control.Kind["trick_".Length..] };
    }

    private BattleMovie? ReadBattleMovie(ActiveMainGameAbilities ab, NativeActionHandles h, UiFocusTelemetry? ui)
    {
        if (!NativeBattleSkip || ab.ActiveMainGameStateClass is not (TrickAbility or RuleAbility)) return null;
        ulong ability=ab.MovieAbility;
        if (!MovieObject(ability,ab.ActiveMainGameStateClass)) return new(0,0,"ambiguous_ability",false,false);
        if (ab.ActiveMainGameStateClass==RuleAbility) return ObserveFamMovie();
        if (h.CoinFlipAbilityActive || h.CoinFlipQte!=null || ab.ActiveCoinFlipIsHeavenOrHell ||
            _pendingTrickRuleId=="heaven_or_hell") return new(0,0,"trick_qte",false,false);
        if (ui==null || h.HandCardsDiscardMode || h.HandChoiceLeftCompPtr!=0 || h.HandChoiceRightCompPtr!=0 ||
            h.ChoiceButtonCompPtrs is {Count:>0} || ui.ChoiceCount!=0 || ui.IsDifficultySelectOpen ||
            ui.IsGameMenuOpen || ui.IsDangerSaveResetModal || ui.IsSettingConfirmModalOpen)
            return new(0,0,"trick_modal",false,false);

        int frameOffset=FindPropertyOffsetByName(ability,"UberGraphFrame");
        if (frameOffset<=0) return new(0,0,"trick_graph",false,false);
        if (MovieFields(ability) is not { } fields) return new(0,0,"trick_fields",false,false);
        ulong frame=ReadUInt64(ability+(ulong)frameOffset);
        if (!IsLikelyUserPtr(frame)) return new(0,0,"trick_frame",false,false);
        ulong owner=ReadUInt64(frame+(ulong)fields.Movie);
        if (owner==0) return null;
        if (!MovieObject(owner,TrickMovieClass)) return new(0,0,"trick_owner",false,false);
        // PC 201 creates this widget after playing the selected public card.
        // The coin-flip skill and unidentified card data get no skip permission.
        ulong card=ReadUInt64(frame+(ulong)fields.Card);
        if (!IsLiveNonGarbageUObject(card) || !IsObjectSubclassOf(card,"BCS_SkillItemDataAsset") ||
            ReadOptionalInt32(card+(ulong)_off.SkillItemIdOffset) is not (>=1 and <=10 and not 8))
            return new(0,0,"trick_card",false,false);
        return ReadMovieButton(owner);
    }

    private BattleMovie ReadMovieButton(ulong owner)
    {
        if (ViewportIssue(owner) is { } issue) return new(0,0,issue,false,false);
        ulong button=ReadUInt64(owner+0x348);
        if (!MovieObject(button,SkipButtonClass) || ReadObjectName(button)!="SkipButton" ||
            !MovieTreeContains(owner,button) || ReadBytes(button+0x328,1) is not [0])
            return new(0,0,"trick_binding",false,false);
        ulong inner=ReadUInt64(button+0x358);
        if (!MovieObject(inner,"Button") || ReadObjectName(inner)!="SkipButton" ||
            !MovieTreeContains(button,inner)) return new(0,0,"trick_inner",false,false);
        if (ReadBytes(button+0x710,5) is not [var available, var focused, var pressed, var mounted, var listening] ||
            available>1 || focused>1 || pressed>1 || mounted>1 || listening>1)
            return new(0,0,"trick_unreadable",false,false);
        BattleMovie Result(string kind,bool ready=false) => new(owner,button,kind,ready,pressed==1){Focused=focused==1};
        if (pressed!=0 || ReadBytes(owner+0x490,1) is not [0]) return Result("trick_ended");
        if (available!=1 || mounted!=1 || listening!=1) return Result("trick_disabled");
        if (!MovieVisible(owner)) return Result("trick_hidden");
        if (!MovieVisible(button)) return Result("trick_button_hidden");
        if (!MovieVisible(inner,leaf:true)) return Result("trick_inner_hidden");
        if (!BoundSkipListener(owner,button)) return Result("trick_listener");
        return Result("trick",true);
    }
}
