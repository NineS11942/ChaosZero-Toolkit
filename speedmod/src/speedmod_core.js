/**
 * Chaos Zero Nightmare — SpeedMod v2 Core (PC & Mobile Unified)
 * Target: cznlive@1.0.885 (R:198, V8 12.4.254.21 + Cocos2d-x JSB)
 *
 * Features:
 *   1. True Global Speedup (1.0x .. 10.0x, Lobby + Map + Story + UI + Battle, zero N*N double-scaling)
 *      - Keeps ignore_timescale_scheduler at 1x (0.5s card long-press & tooltips stay intact)
 *      - Auto-Guard drops back to 1x during Spark / R-Spark / Card Select / Event Select popups & system stops,
 *        and respects server-forced multi_battle_speed in real-time Co-Op Multiplay
 *      - Anti-detection hygiene: keeps Xcent TSS heartbeat timers at 1x wall-clock
 *   2. Mode 1 (方式1: 全局/UI动画跳过 + 战斗攻击去动作直出受击特效与伤害, 完整保留逻辑帧事件)
 *   3. Mode 2 (方式2: 正常看动画 + 丝滑出牌/出招零卡顿等待, 切入动画不断触不锁牌, 保留服务端回包序)
 *   4. Draggable Touch/Mouse Floating Pill + Popup Panel (Mobile & PC) + Hotkeys (F8/F9/F10/F11/F12)
 */
(function () {
    'use strict';

    var G = (typeof globalThis !== 'undefined') ? globalThis : (typeof global !== 'undefined' ? global : this);
    if (G.__CZN_SPEEDMOD_INSTALLED__) return;
    G.__CZN_SPEEDMOD_INSTALLED__ = true;

    var CFG_KEY = 'czn_speedmod_cfg_v2';
    var PRESETS = [1, 2, 3, 5];
    var PANEL_PRESETS = [1, 2, 3, 5, 8];

    // Verified 1.0.885 (R:198) Engine Enum Constants (see speedmod/ARCHITECTURE_AND_PITFALLS.md)
    var PRESET_STATE_DURING = 3;          // PRESET_COMMAND_STATE.DURING               (animation_node_defines.js:155)
    var PRESET_STATE_END = 7;             // PRESET_COMMAND_STATE.END                  (animation_node_defines.js:163)
    var STAGE_UI_NONE = 0;                // STAGE_UI_STATE.NONE                       (battle_defines.js:76)
    var STAGE_UI_IDLE = 1;                // STAGE_UI_STATE.IDLE                       (battle_defines.js:78)
    var STAGE_UI_SLIDE_IN = 2;            // STAGE_UI_STATE.SLIDE_IN                   (battle_defines.js:80)
    var STAGE_UI_SLIDE_OUT = 3;           // STAGE_UI_STATE.SLIDE_OUT                  (battle_defines.js:82)
    var STAGE_UI_ONLY_TOTAL_DAMAGE = 4;   // STAGE_UI_STATE.ONLY_TOTAL_DAMAGE          (battle_defines.js:84)
    var STAGE_UI_HIDE = 5;                // STAGE_UI_STATE.HIDE                       (battle_defines.js:86)
    var SCENE_LAYER_HAND_CARD = 22;       // SceneLayerType._126_HandCard              (layertype_enums.js:51)
    var SCENE_LAYER_HAND_CARD_EFFECT = 24;// SceneLayerType._128_HandCardEffect        (layertype_enums.js:55)
    var SETTING_TYPE_HUD = 2;             // ANINODE_SETTING_TYPE.HUD                  (animation_node_structs.js:16)
    var HUD_REASON_ANIM = 'ANIM_EVENT';
    var HUD_REASON_CUTIN = 'CUTIN';
    var CARD_UI_STATE_USE = 2;            // CardUIState.USE                           (card_ui_layout.js:23)
    var CARD_SELECT_UI_R_SPARK = 0;       // GameCardSelectUIType.R_SPARK              (ui_defines.js:42)
    var CARD_SELECT_UI_R_SPARK_AGAIN = 2; // GameCardSelectUIType.R_SPARK_AGAIN        (ui_defines.js:46)
    var GAME_CMD_TRY_USE_CARD = 5;        // GAME_COMMAND.TRY_USE_CARD                 (game_broadcaster.js:53)
    var INGAME_CUTIN_MODE_CURTAIN = 0;    // INGAME_CUTIN_MODE.CURTAIN                 (battle_defines.js:14)
    var LOGIC_STATE_MAIN_PHASE_AUTO_AVAILABLE = 26; // LogicState.MainPhaseAutoAvailable (battle_state_enums.js:57)
    var COMBAT_STYLE_CLOSE_COMBAT = 1;    // CombatStyle.CLOSE_COMBAT                  (game_define.js:861)
    var COMBAT_STYLE_AREA_ATTACK = 3;     // CombatStyle.AREA_ATTACK                   (game_define.js:865)
    // Verified PRESET_COMMAND_TYPE strings for the 10 async ShaderComponent post-process tokens
    // whose playTokenDuringState branch is a no-op `break;` (aninode_component_united.js:652-731, 955-965)
    var MODE1_FAST_END_SHADER_CMDS = {
        rgb_shift: true,
        speed_blur: true,
        wave: true,
        radial_rgb_blur: true,
        screen_gray_scale: true,
        screen_blur: true,
        screen_noise: true,
        fatal_glitch: true,
        fatal_text: true,
        win_noise: true,
    };
    var SHADER_CMD_TO_POOL_KEY = {
        rgb_shift: 'RGB_SHIFT',
        speed_blur: 'SPEED_BLUR',
        wave: 'WAVE',
        radial_rgb_blur: 'RADIAL_RGB_BLUR',
        screen_gray_scale: 'SCREEN_GRAY_SCALE',
        screen_blur: 'SCREEN_BLUR',
        screen_noise: 'SCREEN_NOISE',
        fatal_glitch: 'FATAL_GLITCH',
        win_noise: 'WIN_NOISE',
    };

    var state = {
        speed: 1.0,
        mode1: false,      // Mode 1: UI Skip + Battle Attack/Ultimate Action Skip (direct VFX + damage)
        mode2: false,      // Mode 2: Normal Animations + Smooth Card/Skill Wait Skip
        t2s: true,         // Auto Traditional-to-Simplified Chinese localization (OpenCC t2s)
        autoGuard: true,   // Auto 1x protection during Spark / Card Select / Pause popups
        cdnBypass: true,   // Auto-bypass recoverable CDN 403/timeout using local SSRA manifest
        skipCdnCheck: false, // Optional: skip CDN patch requests completely when local manifest exists
        uiVisible: true,
        posX: -1,
        posY: -1,
        lastPresetStamp: 0,
        panelOpen: false,
        guardActive: false,
        cdnBypassActive: false,
        cdnBypassReason: '',
        cardWaitSkipDepth: 0,
        mode1SkillSkipDepth: 0,
        enemyEnterSkipDepth: 0,
        wallClockWatchdogDepth: 0,
        mainPhaseAutoWatchdogDepth: 0,
        _preBootMainScaled: false,
        _wasMultiplayForced: false,
        _wasCustomScaled: false,
        mainLoaded: false,
        hooks: {
            cocosActions: false,
            cocosLabels: false,
            t2s: false,
            boost: false,
            scheduler: false,
            framework: false,
            actionManager: false,
            actionObjects: false,
            drawFx: false,
            uiLoader: false,
            effect: false,
            battleStage: false,
            battleStageUI: false,
            battleUnitLayout: false,
            battleDeckUI: false,
            battleLogic: false,
            entityEnemy: false,
            entityManager: false,
            animationNode: false,
            unitedComponent: false,
            eventComponent: false,
            shaderComponent: false,
            battleDiag: false,
            previewGuard: false,
            popupGuard: false,
            gameCardSelectUI: false,
            gameCardSelectUIRSpark: false,
            multiplayLobby: false,
            cdnPatch: false,
        },
        hookErrors: [],
        refs: {
            Boost: null,
            AutoSystem: null,
            SchedulerManager: null,
            BattleStageInst: null,
            EntityManager: null,
            GameObjectProvider: null,
            GameResDB: null,
            TextDict: null,
            ToolTip: null,
            PopupStore: null,
            GameCardSelectUIBase: null,
            MovieTransition: null,
            IngameNoticeEventMod: null,
            EventManagerMod: null,
        }
    };

    G.__CZN_SPEEDMOD__ = state;

    function recordHookMissing(modName, methodName) {
        var msg = modName + '.' + methodName;
        if (state.hookErrors.indexOf(msg) < 0) {
            state.hookErrors.push(msg);
        }
        try { console.warn('[SpeedMod] Missing hook target:', msg); } catch (_) {}
    }

/* __INJECT_T2S_DICT__ */

    function isChineseLanguageActive() {
        try {
            if (G.LocalStorage && typeof G.LocalStorage.getRegion === 'function') {
                var reg = G.LocalStorage.getRegion();
                if (reg) return (reg === 'zht' || reg === 'zhs' || reg === 'zh');
            }
            if (typeof G._getenv === 'function') {
                var ul = G._getenv('user.lang', 'zht');
                if (ul) return (ul === 'zht' || ul === 'zhs' || ul === 'zh');
            }
        } catch (_) {}
        return true;
    }

    function shouldConvertT2S() {
        return !!(state.t2s && typeof convertT2S === 'function' && isChineseLanguageActive());
    }

    G.__CZN_CONVERT_T2S__ = function (s) {
        return shouldConvertT2S() ? convertT2S(s) : s;
    };

    // -------------------------------------------------------------------------
    // Safe Engine Helpers & Native RefID Tracking
    // -------------------------------------------------------------------------
    function getRefId(obj) {
        if (!obj) return null;
        try {
            if (typeof G._get_cocos_refid === 'function') {
                return G._get_cocos_refid(obj);
            }
            if (G.yuna && typeof G.yuna.get_cocos_refid === 'function') {
                return G.yuna.get_cocos_refid(obj);
            }
        } catch (_) {}
        return null;
    }

    function isValidObj(obj) {
        if (!obj) return false;
        try {
            if (typeof G._get_cocos_refid === 'function') {
                return G._get_cocos_refid(obj) != null;
            }
            if (G.yuna && typeof G.yuna.get_cocos_refid === 'function') {
                return G.yuna.get_cocos_refid(obj) != null;
            }
            return true;
        } catch (_) {
            return false;
        }
    }

    function getPos(node) {
        try {
            var p = node.getPosition();
            if (Array.isArray(p)) return { x: Number(p[0]) || 0, y: Number(p[1]) || 0 };
            if (p && typeof p.x === 'number') return { x: p.x, y: p.y };
            if (typeof node.getPositionX === 'function') return { x: node.getPositionX(), y: node.getPositionY() };
        } catch (_) {}
        return { x: 0, y: 0 };
    }

    function setPos(node, x, y) {
        try { node.setPosition(x, y); } catch (_) {
            try { node.setPosition(cc.Vector2 ? cc.Vector2(x, y) : { x: x, y: y }); } catch (__e) {}
        }
    }

    function setSize(node, w, h) {
        try {
            node.setContentSize(cc.Size ? cc.Size(w, h) : { width: w, height: h });
        } catch (_) {
            try { node.setContentSize(w, h); } catch (__e) {}
        }
    }

    function getWinSize() {
        try {
            var s = cc.Director.getInstance().getWinSize();
            if (Array.isArray(s)) return { width: s[0] || 1920, height: s[1] || 1080 };
            if (s && s.width) return { width: s.width, height: s.height };
        } catch (_) {}
        return { width: 1920, height: 1080 };
    }

    function applyParsedPreset(parsed) {
        if (!parsed || typeof parsed !== 'object') return;
        if (typeof parsed.speed === 'number' && parsed.speed >= 1 && parsed.speed <= 10) {
            state.speed = Math.round(parsed.speed * 2) / 2;
        }
        if (typeof parsed.mode1 === 'boolean') state.mode1 = parsed.mode1;
        if (typeof parsed.mode2 === 'boolean') state.mode2 = parsed.mode2;
        if (typeof parsed.t2s === 'boolean') state.t2s = parsed.t2s;
        if (typeof parsed.autoGuard === 'boolean') state.autoGuard = parsed.autoGuard;
        if (typeof parsed.cdnBypass === 'boolean') state.cdnBypass = parsed.cdnBypass;
        if (typeof parsed.skipCdnCheck === 'boolean') state.skipCdnCheck = parsed.skipCdnCheck;
        if (typeof parsed.uiVisible === 'boolean') state.uiVisible = parsed.uiVisible;
    }

    function readExternalPresetObject() {
        if (G.__CZN_PRESET_OVERRIDE__ && typeof G.__CZN_PRESET_OVERRIDE__ === 'object') {
            return G.__CZN_PRESET_OVERRIDE__;
        }
        try {
            if (!cc || !cc.FileUtils) return null;
            var fu = cc.FileUtils.getInstance();
            if (!fu || typeof fu.getWritablePath !== 'function' || typeof fu.getStringFromFile !== 'function') return null;
            var wp = fu.getWritablePath() || '';
            var candidates = [wp + '/../../speedmod_preset.json', wp + '/speedmod_preset.json'];
            for (var i = 0; i < candidates.length; i++) {
                var p = candidates[i];
                if (typeof fu.isFileExist === 'function' && !fu.isFileExist(p)) continue;
                var txt = fu.getStringFromFile(p);
                if (txt && txt.trim()) {
                    return JSON.parse(txt);
                }
            }
        } catch (_) {}
        return null;
    }

    function loadConfig() {
        try {
            if (cc && cc.UserDefault) {
                var raw = cc.UserDefault.getInstance().getStringForKey(CFG_KEY, '');
                if (raw) {
                    var parsed = JSON.parse(raw);
                    if (parsed && typeof parsed === 'object') {
                        applyParsedPreset(parsed);
                        if (typeof parsed.posX === 'number') state.posX = parsed.posX;
                        if (typeof parsed.posY === 'number') state.posY = parsed.posY;
                        if (typeof parsed.lastPresetStamp === 'number') state.lastPresetStamp = parsed.lastPresetStamp;
                    }
                }
            }
        } catch (_) {}

        try {
            var extPreset = readExternalPresetObject();
            if (extPreset && typeof extPreset === 'object') {
                var stamp = Number(extPreset.presetStamp) || 1;
                if (stamp > state.lastPresetStamp) {
                    applyParsedPreset(extPreset);
                    state.lastPresetStamp = stamp;
                    saveConfig();
                }
            }
        } catch (_) {}
    }

    function saveConfig() {
        try {
            if (!cc || !cc.UserDefault) return;
            var payload = JSON.stringify({
                speed: state.speed,
                mode1: state.mode1,
                mode2: state.mode2,
                t2s: state.t2s,
                autoGuard: state.autoGuard,
                cdnBypass: state.cdnBypass,
                skipCdnCheck: state.skipCdnCheck,
                uiVisible: state.uiVisible,
                posX: Math.round(state.posX),
                posY: Math.round(state.posY),
                lastPresetStamp: state.lastPresetStamp,
            });
            var ud = cc.UserDefault.getInstance();
            ud.setStringForKey(CFG_KEY, payload);
            if (typeof ud.flush === 'function') ud.flush();
        } catch (_) {}
    }

    // -------------------------------------------------------------------------
    // Pre-Boot CDN 403 / Timeout Auto-Bypass & Optional Skip (Option A)
    // -------------------------------------------------------------------------
    var cdnPatchCtx = {
        installed: false,
        origGetenv: null,
        origSetenv: null,
        origStartPatch: null,
        origStartPatchDolphin: null,
        origStopPatch: null,
        origRestartContent: null,
        normalPatchStarted: false,
        bypassTriggered: false,
        verifySessionActive: false,
        downloadCommitted: false,
        prefetchStarted: false,
    };

    var PATCH_ARCHIVE_MUTATING_STATUS_RE = /^(?:downloading|migrating|verifying_files)/i;

    function installGlobalWrapper(name, wrappedFn) {
        try {
            G[name] = wrappedFn;
            if (G[name] === wrappedFn) return true;
        } catch (_) {}
        try {
            Object.defineProperty(G, name, {
                value: wrappedFn,
                writable: true,
                configurable: true,
                enumerable: true,
            });
            return G[name] === wrappedFn;
        } catch (_) {
            return false;
        }
    }

    function isPreBootResourcesLoaded() {
        return !!(G.pre && G.pre.is_load_application_resources);
    }

    function isSsraVerifyRequested() {
        try {
            var fn = cdnPatchCtx.origGetenv || G._getenv;
            if (typeof fn === 'function') {
                return String(fn.call(G, 'archive.ssra.verify.request', '')) === '1';
            }
        } catch (_) {}
        return false;
    }

    function isPrePatchBlockedByMaintenanceOrVerify() {
        if (cdnPatchCtx.verifySessionActive) return true;
        if (isSsraVerifyRequested()) return true;
        if (G.pre && G.pre.is_maintenance) return true;
        return false;
    }

    function isPatchAwaitingDownloadApproval() {
        try {
            var fn = cdnPatchCtx.origGetenv || G._getenv;
            if (typeof fn === 'function') {
                return String(fn.call(G, 'patch.status', '') || '') === 'ask_download';
            }
        } catch (_) {}
        return false;
    }

    // Only latch downloadCommitted once local archive mutation/verification has actually started
    // (approved === 'true', download_complete > 0 bytes written, or downloading/migrating/verifying_files).
    // Never latch permanently on patch.download_total > 0 (populated prior to approval and stale across retries).
    function isLocalArchiveMutating() {
        if (cdnPatchCtx.downloadCommitted) return true;
        try {
            var fn = cdnPatchCtx.origGetenv || G._getenv;
            if (typeof fn === 'function') {
                if (String(fn.call(G, 'patch.download.approved', '') || '') === 'true') {
                    cdnPatchCtx.downloadCommitted = true;
                    return true;
                }
                if (Number(fn.call(G, 'patch.download_complete', '0')) > 0) {
                    cdnPatchCtx.downloadCommitted = true;
                    return true;
                }
                var rawStatus = String(fn.call(G, 'patch.status', '') || '');
                if (rawStatus === 'verifying_files') {
                    cdnPatchCtx.verifySessionActive = true;
                    cdnPatchCtx.downloadCommitted = true;
                    return true;
                }
                if (PATCH_ARCHIVE_MUTATING_STATUS_RE.test(rawStatus)) {
                    cdnPatchCtx.downloadCommitted = true;
                    return true;
                }
            }
        } catch (_) {}
        return false;
    }

    function findLocalSsraManifestPath() {
        try {
            if (typeof cc === 'undefined' || !cc || !cc.FileUtils || typeof cc.FileUtils.getInstance !== 'function') {
                return '';
            }
            var fu = cc.FileUtils.getInstance();
            if (!fu || typeof fu.isFileExist !== 'function') return '';

            var envManifest = '';
            try {
                var fn = cdnPatchCtx.origGetenv || G._getenv;
                if (typeof fn === 'function') {
                    envManifest = String(fn.call(G, 'archive.ssra.manifest', '') || '').trim();
                }
            } catch (_) {}

            var wp = '';
            try {
                if (typeof fu.getWritablePath === 'function') {
                    wp = String(fu.getWritablePath() || '').replace(/[\\/]+$/, '');
                }
            } catch (_) {}

            var candidates = [];
            if (envManifest) {
                candidates.push(envManifest);
                if (wp && !/^(?:[a-zA-Z]:[\\/]|\/)/.test(envManifest)) {
                    candidates.push(wp + '/' + envManifest.replace(/^[\\/]+/, ''));
                }
            }
            if (wp) {
                candidates.push(wp + '/gameres/manifest.ssra');
            }
            candidates.push('gameres/manifest.ssra');

            for (var i = 0; i < candidates.length; i++) {
                var p = candidates[i];
                if (p && fu.isFileExist(p)) {
                    return p;
                }
            }
        } catch (_) {}
        return '';
    }

    function hasLocalSsraManifest() {
        return !!findLocalSsraManifestPath();
    }

    function isRecoverableCdnPatchError(errVal) {
        if (!errVal) return false;
        var s = String(errVal);
        if (!s.trim()) return false;
        // Never bypass local disk full / local storage I/O / verify corruption errors
        if (/E20114|E20115|E21301|E21400|not enough storage|can't write storage|cannot (?:open|write|read|commit) download file/i.test(s)) {
            return false;
        }
        return /E224\d\d|HTTP\s*(?:403|404|408|429|5\d\d)|remote access denied|remote file not found|remote server error|unexpected HTTP response|download timed out|timed?\s*out|connection failed|TLS connection failed|name resolution failed|download transport failed|can'?t get data file|cannot get data file/i.test(s);
    }

    function canTriggerCdnBypassNow(allowPausedOnRecoverable) {
        if (!state.cdnBypass && !state.skipCdnCheck) return false;
        if (isPreBootResourcesLoaded()) return false;
        if (!cdnPatchCtx.normalPatchStarted) return false;
        if (!allowPausedOnRecoverable && G.pre && G.pre.pause_director_after_draw) return false;
        if (isPrePatchBlockedByMaintenanceOrVerify()) return false;
        if (isLocalArchiveMutating()) return false;
        if (isPatchAwaitingDownloadApproval()) return false;
        return hasLocalSsraManifest();
    }

    function activateCdnBypass(reason) {
        if (cdnPatchCtx.bypassTriggered) return true;
        cdnPatchCtx.bypassTriggered = true;
        state.cdnBypassActive = true;
        state.cdnBypassReason = String(reason || '');
        try {
            if (typeof cdnPatchCtx.origStopPatch === 'function') {
                cdnPatchCtx.origStopPatch.call(G);
            }
        } catch (_) {}
        try {
            if (typeof cdnPatchCtx.origGetenv === 'function' && typeof cdnPatchCtx.origSetenv === 'function') {
                var curManifest = String(cdnPatchCtx.origGetenv.call(G, 'archive.ssra.manifest', '') || '').trim();
                if (!curManifest) {
                    var matchedPath = findLocalSsraManifestPath() || 'gameres/manifest.ssra';
                    cdnPatchCtx.origSetenv.call(G, 'archive.ssra.manifest', matchedPath);
                }
                // Clear patch.download.completed so init.js:452-456 does not flash showDownloadCompleteProgress()
                cdnPatchCtx.origSetenv.call(G, 'patch.download.completed', 'false');
                cdnPatchCtx.origSetenv.call(G, 'patch.error', '');
                cdnPatchCtx.origSetenv.call(G, 'patch.status', 'complete');
            }
        } catch (_) {}
        // Close any visible pre-boot collecting / recoverable error dialog and resume pre-boot loop
        try {
            if (G.TitleScenePre) {
                if (typeof G.TitleScenePre.hideCollectingPopup === 'function') {
                    G.TitleScenePre.hideCollectingPopup();
                }
                if (typeof G.TitleScenePre.hideNoticePopup === 'function') {
                    G.TitleScenePre.hideNoticePopup();
                }
            }
        } catch (_) {}
        try {
            if (G.pre && G.pre.pause_director_after_draw && !G.pre.is_maintenance &&
                !isPrePatchBlockedByMaintenanceOrVerify() && !isPreBootResourcesLoaded()) {
                G.pre.pause_director_after_draw = false;
            }
        } catch (_) {}
        try {
            console.warn('[SpeedMod][CDN] Bypassed CDN patch using local SSRA manifest:', state.cdnBypassReason);
        } catch (_) {}
        try { refreshUI(); } catch (_) {}
        return true;
    }

    function resetCdnPatchCycle() {
        cdnPatchCtx.normalPatchStarted = false;
        cdnPatchCtx.bypassTriggered = false;
        cdnPatchCtx.verifySessionActive = false;
        cdnPatchCtx.downloadCommitted = false;
        cdnPatchCtx.prefetchStarted = false;
        state.cdnBypassActive = false;
        state.cdnBypassReason = '';
    }

    function toggleCdnBypass() {
        state.cdnBypass = !state.cdnBypass;
        saveConfig();
        if (state.cdnBypass &&
            cdnPatchCtx.installed &&
            !cdnPatchCtx.bypassTriggered) {
            try {
                var fn = cdnPatchCtx.origGetenv || G._getenv;
                var curErr = (typeof fn === 'function') ? String(fn.call(G, 'patch.error', '') || '') : '';
                // Allow manual recovery even after init.js:445 set pause_director_after_draw = true on a 403 dialog
                if (curErr && isRecoverableCdnPatchError(curErr) && canTriggerCdnBypassNow(true)) {
                    activateCdnBypass('cdnBypass_manual:' + curErr);
                    return;
                }
            } catch (_) {}
        }
        refreshUI();
    }

    function toggleSkipCdnCheck() {
        state.skipCdnCheck = !state.skipCdnCheck;
        saveConfig();
        if (state.skipCdnCheck &&
            cdnPatchCtx.installed &&
            !cdnPatchCtx.bypassTriggered) {
            try {
                var fn = cdnPatchCtx.origGetenv || G._getenv;
                var curErr = (typeof fn === 'function') ? String(fn.call(G, 'patch.error', '') || '') : '';
                var canRecoverPaused = !curErr || isRecoverableCdnPatchError(curErr);
                if (canRecoverPaused && canTriggerCdnBypassNow(true)) {
                    activateCdnBypass('skipCdnCheck_manual');
                    return;
                }
            } catch (_) {}
        }
        refreshUI();
    }

    function installCdnPatchHooks() {
        if (cdnPatchCtx.installed) return;
        if (typeof G._getenv !== 'function') {
            recordHookMissing('prePatch', '_getenv');
            return;
        }
        if (typeof G._setenv !== 'function') {
            recordHookMissing('prePatch', '_setenv');
            return;
        }
        if (typeof G._start_patch !== 'function') {
            recordHookMissing('prePatch', '_start_patch');
            return;
        }
        if (G._start_patch.__smCdnHooked && G._getenv.__smCdnHooked) {
            cdnPatchCtx.installed = true;
            state.hooks.cdnPatch = true;
            return;
        }

        cdnPatchCtx.origGetenv = G._getenv;
        cdnPatchCtx.origSetenv = G._setenv;
        cdnPatchCtx.origStartPatch = G._start_patch;
        cdnPatchCtx.origStartPatchDolphin = (typeof G._start_patch_dolphin === 'function') ? G._start_patch_dolphin : null;
        cdnPatchCtx.origStopPatch = (typeof G._stop_patch === 'function') ? G._stop_patch : null;
        cdnPatchCtx.origRestartContent = (typeof G._restart_content === 'function') ? G._restart_content : null;

        function makeStartPatchWrapper(origFn) {
            var wrapped = function () {
                var shouldVal = '';
                try {
                    shouldVal = String(cdnPatchCtx.origGetenv.call(G, 'patch.should', '') || '');
                } catch (_) {}

                var hasLocal = hasLocalSsraManifest();

                if (shouldVal === 'prefetch') {
                    var prefetchBlocked = isPrePatchBlockedByMaintenanceOrVerify();
                    if (state.skipCdnCheck && !prefetchBlocked && hasLocal) {
                        try {
                            console.log('[SpeedMod][CDN] Skipped CDN prefetch (skipCdnCheck=ON, local manifest present)');
                        } catch (_) {}
                        return;
                    }
                    cdnPatchCtx.prefetchStarted = true;
                    return origFn.apply(this, arguments);
                }

                // Normal patch phase triggered by TitleScenePre.startPatch() or _start_patch_dolphin
                // Latch verifySessionActive BEFORE native C++ clears archive.ssra.verify.request
                cdnPatchCtx.verifySessionActive = isSsraVerifyRequested();
                cdnPatchCtx.downloadCommitted = false;
                cdnPatchCtx.normalPatchStarted = true;
                cdnPatchCtx.bypassTriggered = false;
                state.cdnBypassActive = false;
                state.cdnBypassReason = '';

                var blocked = isPrePatchBlockedByMaintenanceOrVerify();
                if (state.skipCdnCheck && !blocked && hasLocal) {
                    activateCdnBypass('skipCdnCheck');
                    return;
                }

                // Clear stale recoverable prefetch error so normal patch gets a clean check first
                try {
                    var prevErr = cdnPatchCtx.origGetenv.call(G, 'patch.error', '');
                    if (prevErr && isRecoverableCdnPatchError(prevErr)) {
                        cdnPatchCtx.origSetenv.call(G, 'patch.error', '');
                    }
                } catch (_) {}

                return origFn.apply(this, arguments);
            };
            wrapped.__smCdnHooked = true;
            return wrapped;
        }

        var wrappedStartPatch = makeStartPatchWrapper(cdnPatchCtx.origStartPatch);

        var wrappedGetenv = function (key) {
            // Scope _getenv interception strictly to pre-boot before main application resources load
            if (isPreBootResourcesLoaded()) {
                return cdnPatchCtx.origGetenv.apply(this, arguments);
            }
            if (key === 'patch.error') {
                var errVal = cdnPatchCtx.origGetenv.apply(this, arguments);
                if (cdnPatchCtx.bypassTriggered) {
                    return '';
                }
                if (errVal && isRecoverableCdnPatchError(errVal)) {
                    if (canTriggerCdnBypassNow(false)) {
                        activateCdnBypass(errVal);
                        return '';
                    }
                    // Suppress leftover prefetch CDN error before TitleScenePre.startPatch()
                    // ONLY when prefetch actually started and verinfo has no error,
                    // without forging patch.status="complete" prematurely.
                    var verinfoErr = '';
                    try {
                        verinfoErr = String(cdnPatchCtx.origGetenv.call(G, 'verinfo.error', '') || '');
                    } catch (_) {}
                    if (!cdnPatchCtx.normalPatchStarted &&
                        cdnPatchCtx.prefetchStarted === true &&
                        verinfoErr === '' &&
                        (state.cdnBypass || state.skipCdnCheck) &&
                        !isPrePatchBlockedByMaintenanceOrVerify() &&
                        !isLocalArchiveMutating() &&
                        hasLocalSsraManifest()) {
                        return '';
                    }
                }
                return errVal;
            }
            if (key === 'patch.status') {
                if (cdnPatchCtx.bypassTriggered &&
                    cdnPatchCtx.normalPatchStarted &&
                    (!G.pre || !G.pre.pause_director_after_draw) &&
                    !isPrePatchBlockedByMaintenanceOrVerify()) {
                    return 'complete';
                }
                var rawStatus = cdnPatchCtx.origGetenv.apply(this, arguments);
                if (rawStatus) {
                    var statusStr = String(rawStatus);
                    if (statusStr === 'verifying_files') {
                        cdnPatchCtx.verifySessionActive = true;
                        cdnPatchCtx.downloadCommitted = true;
                    } else if (PATCH_ARCHIVE_MUTATING_STATUS_RE.test(statusStr)) {
                        cdnPatchCtx.downloadCommitted = true;
                    }
                }
                return rawStatus;
            }
            return cdnPatchCtx.origGetenv.apply(this, arguments);
        };
        wrappedGetenv.__smCdnHooked = true;

        var okStart = installGlobalWrapper('_start_patch', wrappedStartPatch);
        var okGetenv = installGlobalWrapper('_getenv', wrappedGetenv);

        if (cdnPatchCtx.origStartPatchDolphin) {
            var wrappedStartPatchDolphin = makeStartPatchWrapper(cdnPatchCtx.origStartPatchDolphin);
            installGlobalWrapper('_start_patch_dolphin', wrappedStartPatchDolphin);
        }

        if (cdnPatchCtx.origRestartContent) {
            var wrappedRestartContent = function () {
                resetCdnPatchCycle();
                return cdnPatchCtx.origRestartContent.apply(this, arguments);
            };
            wrappedRestartContent.__smCdnHooked = true;
            installGlobalWrapper('_restart_content', wrappedRestartContent);
        }

        if (okStart && okGetenv) {
            cdnPatchCtx.installed = true;
            state.hooks.cdnPatch = true;
        } else {
            if (!okStart) recordHookMissing('prePatch', '_start_patch(readonly)');
            if (!okGetenv) recordHookMissing('prePatch', '_getenv(readonly)');
        }
    }

    // -------------------------------------------------------------------------
    // Pull-Based Protection Guard & Single-Authority BoostSchedulerState Control
    // -------------------------------------------------------------------------
    function isMultiplayForced() {
        try {
            var b = state.refs.Boost || G.Boost;
            if (b && typeof b.isContentForced === 'function' && b.isContentForced()) {
                return true;
            }
        } catch (_) {}
        return false;
    }

    function isMiniGameScene() {
        try {
            var sm = G.SceneManager;
            if (!sm) return false;
            if (sm.isMiniGameNow) return true;
            if (typeof sm.getCurrentSceneName === 'function') {
                var sname = sm.getCurrentSceneName();
                if (sname === 'rhythm_game' || sname === 'tycoon_rooty') return true;
            }
        } catch (_) {}
        return false;
    }

    // Pure pull-based Auto-Guard: derives live state directly from native PopupStore,
    // stop_scheduler_set, minigame scenes, and BattleStage popups (zero push-counter leak).
    function isGuardActive() {
        if (!state.autoGuard) return false;
        if (isMiniGameScene()) return true;
        try {
            var sm = state.refs.SchedulerManager || G.SchedulerManager;
            if (sm && sm.stop_scheduler_set && sm.stop_scheduler_set.size > 0) {
                return true;
            }
        } catch (_) {}
        try {
            var ps = state.refs.PopupStore;
            var CardSelBase = state.refs.GameCardSelectUIBase;
            if (ps && Array.isArray(ps.popups) && CardSelBase) {
                for (var i = 0; i < ps.popups.length; i++) {
                    var p = ps.popups[i];
                    if (p && !p.close_started && isValidObj(p.root) && (p instanceof CardSelBase)) {
                        return true;
                    }
                }
            }
        } catch (_) {}
        try {
            var bs = state.refs.BattleStageInst;
            if (bs && !bs.terminated) {
                if (bs.deck_ui && bs.deck_ui.select_popup &&
                    !bs.deck_ui.select_popup.close_started &&
                    isValidObj(bs.deck_ui.select_popup.root || bs.deck_ui.select_popup)) {
                    return true;
                }
                if (bs.unknownDeckUI && !bs.unknownDeckUI.terminated && isValidObj(bs.unknownDeckUI) &&
                    (typeof bs.unknownDeckUI.isVisible !== 'function' || bs.unknownDeckUI.isVisible())) {
                    return true;
                }
            }
        } catch (_) {}
        return false;
    }

    // Returns desired global BoostSchedulerState rate, or null when vanilla Boost owns the rate
    // (1.0x user speed, or Co-Op Multiplay server-forced speed under Auto-Guard).
    function getDesiredBoostRate() {
        if (state.autoGuard && isMultiplayForced()) return null;
        if (state.speed <= 1.0) return null;
        if (isGuardActive()) return 1.0;
        return state.speed;
    }

    function isMainReadyForSkip() {
        if (!state.mainLoaded) return false;
        if (isGuardActive()) return false;
        if (state.autoGuard && isMultiplayForced()) return false;
        try {
            if (G.SceneManager && typeof G.SceneManager.getCurrentSceneName === 'function') {
                var sname = G.SceneManager.getCurrentSceneName();
                if (!sname) return false;
            }
        } catch (_) {}
        return true;
    }

    function shouldSkipAnimMode1() {
        return state.mode1 && isMainReadyForSkip();
    }

    function shouldSkipCardWait() {
        return (state.mode1 || state.mode2) && !isGuardActive() && !(state.autoGuard && isMultiplayForced()) && state.mainLoaded;
    }

    function getEffectiveSpeed() {
        if (state.autoGuard && isMultiplayForced()) {
            try {
                var b = state.refs.Boost || G.Boost;
                if (b && typeof b.getEffectiveBaseRate === 'function') {
                    return Math.max(1.0, Number(b.getEffectiveBaseRate()) || 1.0);
                }
            } catch (_) {}
            return 1.0;
        }
        if (isGuardActive()) return 1.0;
        return state.speed;
    }

    var _inApplyScale = false;
    var _smInApplyRate = false;

    function applyBoostRateDirect(sm, rate) {
        if (!sm || typeof sm.applyBoostRate !== 'function') return;
        _smInApplyRate = true;
        try {
            sm.applyBoostRate(rate);
        } catch (_) {
        } finally {
            _smInApplyRate = false;
        }
    }

    function applyTimeScaleNow() {
        if (_inApplyScale) return;
        if (!G.cc || !cc.Director) return;
        _inApplyScale = true;
        try {
            var guardNow = isGuardActive();
            var guardChanged = (guardNow !== state.guardActive);
            state.guardActive = guardNow;

            var sm = state.refs.SchedulerManager || G.SchedulerManager;
            var b = state.refs.Boost || G.Boost;
            var dir = cc.Director.getInstance();
            if (!dir) return;

            // Pre-boot fallback (before main modules / SchedulerManager load)
            if (!sm || !sm.boost_state || typeof sm.applyBoostRate !== 'function') {
                var preSched = (typeof dir.getSchedulerByIndex === 'function')
                    ? dir.getSchedulerByIndex(0)
                    : (typeof dir.getScheduler === 'function' ? dir.getScheduler() : null);
                if (preSched && isValidObj(preSched)) {
                    var preDesired = getDesiredBoostRate();
                    if (preDesired != null && preDesired > 1.0) {
                        var pCur = preSched.getTimeScale();
                        if (pCur > 0 && Math.abs(pCur - preDesired) > 0.001) {
                            preSched.setTimeScale(preDesired);
                            state._preBootMainScaled = true;
                        }
                    } else if (state._preBootMainScaled) {
                        var pCurReset = preSched.getTimeScale();
                        if (pCurReset > 0 && Math.abs(pCurReset - 1.0) > 0.001) {
                            preSched.setTimeScale(1.0);
                        }
                        state._preBootMainScaled = false;
                    }
                }
                if (guardChanged) refreshUI();
                return;
            }

            // Real-time Co-Op Multiplay under Auto-Guard: hand rate control cleanly back to vanilla Boost
            if (state.autoGuard && isMultiplayForced()) {
                if (!state._wasMultiplayForced || state._wasCustomScaled) {
                    state._wasMultiplayForced = true;
                    state._wasCustomScaled = false;
                    var mpRate = (b && typeof b.getEffectiveBaseRate === 'function') ? b.getEffectiveBaseRate() : 1.0;
                    applyBoostRateDirect(sm, mpRate);
                }
                if (guardChanged) refreshUI();
                return;
            }
            state._wasMultiplayForced = false;

            var desired = getDesiredBoostRate();
            if (desired == null) {
                // User is at 1.0x: when transitioning down from custom speed, smoothly restore vanilla Boost rate
                // through BoostSchedulerState (preserving relative slow-mo, target_stop_states & pause snapshots)
                if (state._wasCustomScaled) {
                    state._wasCustomScaled = false;
                    var vanillaRate = (b && typeof b.getEffectiveBaseRate === 'function') ? b.getEffectiveBaseRate() : 1.0;
                    applyBoostRateDirect(sm, vanillaRate);
                }
                if (guardChanged) refreshUI();
                return;
            }

            state._wasCustomScaled = true;

            var curBoostRate = (typeof sm.boost_state.current_boost_rate === 'number')
                ? sm.boost_state.current_boost_rate
                : 1.0;
            if (Math.abs(curBoostRate - desired) > 0.001) {
                applyBoostRateDirect(sm, desired);
            }

            // Targeted mainSched drift repair for the 3 legacy UI scripts (character_list_savedata, damage_ui, page_gacha)
            // that directly call dir.getSchedulerByIndex(0).setTimeScale(1), strictly preserving 0 pauses,
            // <1 slow-mo, target_stop_states, paused_target_snapshots, and tutorial force-preset cinematics.
            if (desired > 1.0 &&
                !sm.boost_state.paused_target_snapshots &&
                (!sm.stop_scheduler_set || sm.stop_scheduler_set.size === 0) &&
                !(G.TutorialSceneManager && G.TutorialSceneManager.is_during_force_preset_cinematic)) {
                var mainSched = (typeof dir.getSchedulerByIndex === 'function')
                    ? dir.getSchedulerByIndex(0)
                    : null;
                if (mainSched && isValidObj(mainSched) &&
                    (!sm.boost_state.target_stop_states || !sm.boost_state.target_stop_states.has(mainSched))) {
                    var mCur = mainSched.getTimeScale();
                    if (Math.abs(mCur - 1.0) < 0.001) {
                        mainSched.setTimeScale(sm.boost_state.current_boost_rate);
                    }
                }
            }

            if (guardChanged) refreshUI();
        } catch (_) {
        } finally {
            _inApplyScale = false;
        }
    }

    function setUserSpeed(spd) {
        var clamped = Math.max(1.0, Math.min(10.0, Math.round(spd * 2) / 2));
        state.speed = clamped;
        applyTimeScaleNow();
        saveConfig();
        refreshUI();
    }

    function cyclePresetSpeed() {
        var cur = state.speed;
        var next = PRESETS[1]; // default jump to 2x from 1x
        for (var i = 0; i < PRESETS.length; i++) {
            if (Math.abs(cur - PRESETS[i]) < 0.05) {
                next = PRESETS[(i + 1) % PRESETS.length];
                break;
            }
        }
        setUserSpeed(next);
    }

    function toggleMode1() {
        state.mode1 = !state.mode1;
        saveConfig();
        refreshUI();
    }

    function toggleMode2() {
        state.mode2 = !state.mode2;
        saveConfig();
        refreshUI();
    }

    function toggleUIVisible() {
        state.uiVisible = !state.uiVisible;
        if (!state.uiVisible) state.panelOpen = false;
        saveConfig();
        refreshUI();
    }

    function refreshSceneLabelsT2S(node) {
        if (!node || !isValidObj(node)) return;
        try {
            if (!node.__smIgnoreT2S) {
                if (typeof node.__smOrigStr === 'string') {
                    var target = shouldConvertT2S() ? convertT2S(node.__smOrigStr) : node.__smOrigStr;
                    if (typeof node._smRawSetString === 'function') {
                        node._smRawSetString(target);
                    } else if (typeof node.setString === 'function') {
                        node.setString(target);
                    }
                } else if (typeof node.getString === 'function' && typeof node.setString === 'function') {
                    // Never touch editable input widgets
                    var isInput = (typeof ccui !== 'undefined') &&
                        ((ccui.TextField && node instanceof ccui.TextField) || (ccui.EditBox && node instanceof ccui.EditBox));
                    if (!isInput) {
                        var curStr = node.getString();
                        if (typeof curStr === 'string' && curStr.length > 0 && shouldConvertT2S()) {
                            node.__smOrigStr = curStr;
                            node.setString(convertT2S(curStr));
                        }
                    }
                }
            }
            if (typeof node.getChildren === 'function') {
                var ch = node.getChildren();
                if (Array.isArray(ch)) {
                    for (var i = 0; i < ch.length; i++) {
                        refreshSceneLabelsT2S(ch[i]);
                    }
                }
            }
        } catch (_) {}
    }

    function flushLocalizationCachesAndRefresh() {
        try {
            var td = state.refs.TextDict || G.TextDict;
            if (td && td.text && typeof td.text.clear === 'function') {
                td.text.clear();
            }
        } catch (_) {}
        try {
            var rdb = state.refs.GameResDB || G.GameResDB;
            if (rdb && rdb.getCache && typeof rdb.getCache.get === 'function') {
                var tMap = rdb.getCache.get('text');
                if (tMap && typeof tMap.forEach === 'function') {
                    tMap.forEach(function (row) {
                        if (row && typeof row.__smOrigText === 'string') {
                            row.text = shouldConvertT2S() ? convertT2S(row.__smOrigText) : row.__smOrigText;
                        }
                    });
                }
            }
        } catch (_) {}
        try {
            var tt = state.refs.ToolTip || G.ToolTip;
            if (tt) {
                tt._tooltipColorControlMapInitialized = false;
            }
        } catch (_) {}
        try {
            if (cc && cc.Director) {
                var sc = cc.Director.getInstance().getRunningScene();
                if (sc && isValidObj(sc)) {
                    refreshSceneLabelsT2S(sc);
                }
            }
        } catch (_) {}
    }

    function toggleT2S() {
        state.t2s = !state.t2s;
        saveConfig();
        flushLocalizationCachesAndRefresh();
        refreshUI();
    }

    // -------------------------------------------------------------------------
    // Cocos2d-x Native Label / UI Text Catch-All Hooks for Auto T2S
    // (Covers PreTexts on Title/Patcher screen, server JSON strings, and CSB labels)
    // -------------------------------------------------------------------------
    function installCocosLabelT2SHooks() {
        if (state.hooks.cocosLabels || !G.cc) return;
        var hooked = false;

        function wrapStringSetter(proto, methodName) {
            if (!proto || typeof proto[methodName] !== 'function' || proto[methodName].__smT2S) return;
            var orig = proto[methodName];
            if (!proto._smRawSetString && methodName === 'setString') {
                proto._smRawSetString = orig;
            }
            var wrapped = function (str) {
                if (!this.__smIgnoreT2S && typeof str === 'string' && str.length > 0) {
                    this.__smOrigStr = str;
                    if (shouldConvertT2S()) {
                        var args = Array.prototype.slice.call(arguments);
                        args[0] = convertT2S(str);
                        return orig.apply(this, args);
                    }
                }
                return orig.apply(this, arguments);
            };
            wrapped.__smT2S = true;
            proto[methodName] = wrapped;
            hooked = true;
        }

        try {
            if (cc.Label) {
                if (cc.Label.prototype) wrapStringSetter(cc.Label.prototype, 'setString');
                if (typeof cc.Label.createWithTTF === 'function' && !cc.Label.createWithTTF.__smT2S) {
                    var origCreateTTF = cc.Label.createWithTTF;
                    var wrappedCreateTTF = function (text) {
                        var rawText = text;
                        var args = Array.prototype.slice.call(arguments);
                        if (typeof text === 'string' && text.length > 0 && shouldConvertT2S()) {
                            args[0] = convertT2S(text);
                        }
                        var lbl = origCreateTTF.apply(this, args);
                        if (lbl && typeof rawText === 'string') lbl.__smOrigStr = rawText;
                        return lbl;
                    };
                    wrappedCreateTTF.__smT2S = true;
                    cc.Label.createWithTTF = wrappedCreateTTF;
                    hooked = true;
                }
            }
            if (typeof ccui !== 'undefined') {
                if (ccui.Text && ccui.Text.prototype) wrapStringSetter(ccui.Text.prototype, 'setString');
                if (ccui.Button && ccui.Button.prototype) wrapStringSetter(ccui.Button.prototype, 'setTitleText');
                if (ccui.RichElementText && typeof ccui.RichElementText.create === 'function' && !ccui.RichElementText.create.__smT2S) {
                    var origRichCreate = ccui.RichElementText.create;
                    var wrappedRichCreate = function (tag, color, opacity, text) {
                        if (typeof text === 'string' && text.length > 0 && shouldConvertT2S()) {
                            var args = Array.prototype.slice.call(arguments);
                            args[3] = convertT2S(text);
                            return origRichCreate.apply(this, args);
                        }
                        return origRichCreate.apply(this, arguments);
                    };
                    wrappedRichCreate.__smT2S = true;
                    ccui.RichElementText.create = wrappedRichCreate;
                    hooked = true;
                }
            }
        } catch (_) {}

        if (hooked) state.hooks.cocosLabels = true;
    }

    // -------------------------------------------------------------------------
    // Cocos2d-x Native Action Tween Compression (Mode 1 UI / Out-of-Battle Skip)
    // DelayTime is intentionally excluded to avoid turning RepeatForever(DelayTime, CallFunc)
    // loops (e.g. encounter_reveal_ui.js:554) into 100Hz busy loops.
    // -------------------------------------------------------------------------
    function installCocosActionHooks() {
        if (state.hooks.cocosActions || !G.cc) return;
        var actionNames = ['FadeIn', 'FadeOut', 'MoveTo', 'MoveBy', 'ScaleTo', 'ScaleBy'];
        var hookedAny = false;
        for (var i = 0; i < actionNames.length; i++) {
            var cls = cc[actionNames[i]];
            if (cls && typeof cls.create === 'function' && !cls.create.__smHooked) {
                (function (targetCls) {
                    var origCreate = targetCls.create;
                    var wrapped = function (dur) {
                        if (shouldSkipAnimMode1() && !isMiniGameScene() && typeof dur === 'number' && dur > 0.016 && dur <= 3.0) {
                            var args = Array.prototype.slice.call(arguments);
                            args[0] = 0.01;
                            return origCreate.apply(this, args);
                        }
                        return origCreate.apply(this, arguments);
                    };
                    wrapped.__smHooked = true;
                    targetCls.create = wrapped;
                    hookedAny = true;
                })(cls);
            }
        }
        if (hookedAny) state.hooks.cocosActions = true;
    }

    // -------------------------------------------------------------------------
    // ES Module Hooks (Installed after ModuleLoader.loadModules() in main.jbin)
    // -------------------------------------------------------------------------
    async function loadGameModule(ML, relPath) {
        var candidates = ['../' + relPath, './' + relPath, relPath];
        for (var i = 0; i < candidates.length; i++) {
            try {
                var mod = await ML.loadModule(candidates[i]);
                if (mod) return mod;
            } catch (_) {}
        }
        return null;
    }

    function hookBoostModule(mod) {
        if (!mod || state.hooks.boost) return;
        var BoostClass = mod.BoostClass || (mod.Boost && mod.Boost.constructor);
        var BoostInst = mod.Boost;
        if (BoostInst) state.refs.Boost = BoostInst;
        if (!BoostClass || !BoostClass.prototype) {
            recordHookMissing('Boost', 'prototype');
            return;
        }
        var proto = BoostClass.prototype;
        var ok = true;

        // 1) Optional legacy server speed-index guard (removed upstream in 1.0.885)
        var origCheckServer = proto.checkUpdateServerSpeedIdx;
        if (typeof origCheckServer === 'function') {
            proto.checkUpdateServerSpeedIdx = async function () {
                if (state.speed > 1.0) {
                    this.update_server_speed_idx_time = undefined;
                    return;
                }
                if (typeof this.speed_up_idx === 'number' && (this.speed_up_idx < 0 || this.speed_up_idx > 2)) {
                    return;
                }
                return origCheckServer.apply(this, arguments);
            };
        }

        var origUpdateServer = proto.updateServerBoostSpeedIdx;
        if (typeof origUpdateServer === 'function') {
            proto.updateServerBoostSpeedIdx = async function () {
                if (state.speed > 1.0) return;
                if (typeof this.speed_up_idx === 'number' && (this.speed_up_idx < 0 || this.speed_up_idx > 2)) {
                    return;
                }
                return origUpdateServer.apply(this, arguments);
            };
        }

        // 2) Single-authority base rate hook: Boost.applySpeedSetting / notifySettingsChanged /
        //    setCustomTimescale / resetToBaseSpeed all query getEffectiveBaseRate() (boost.js:411).
        var origGetEffectiveBaseRate = proto.getEffectiveBaseRate;
        if (typeof origGetEffectiveBaseRate === 'function') {
            proto.getEffectiveBaseRate = function () {
                var desired = getDesiredBoostRate();
                if (desired != null) {
                    return desired;
                }
                return origGetEffectiveBaseRate.apply(this, arguments);
            };
        } else {
            recordHookMissing('Boost', 'getEffectiveBaseRate');
            ok = false;
        }

        if (typeof proto.applySpeedSetting !== 'function') {
            recordHookMissing('Boost', 'applySpeedSetting');
            ok = false;
        }

        var origEscalate = proto.escalateSpeed;
        if (typeof origEscalate === 'function') {
            proto.escalateSpeed = async function () {
                if (getDesiredBoostRate() != null) {
                    applyTimeScaleNow();
                    return;
                }
                return origEscalate.apply(this, arguments);
            };
        } else {
            recordHookMissing('Boost', 'escalateSpeed');
            ok = false;
        }

        if (ok) state.hooks.boost = true;
    }

    function hookSchedulerModule(mod) {
        if (!mod || state.hooks.scheduler) return;
        var inst = mod.SchedulerManager || G.SchedulerManager;
        if (inst) state.refs.SchedulerManager = inst;
        var cls = mod.SchedulerManagerClass || (inst && inst.constructor);
        if (!cls || !cls.prototype) {
            recordHookMissing('SchedulerManager', 'prototype');
            return;
        }
        var proto = cls.prototype;
        var ok = true;

        // If pre-boot scaled mainSched before BoostSchedulerState existed, normalize mainSched
        // back to current_boost_rate so BoostSchedulerState.applyBoostRate(cur / prev * next) never squares it!
        if (state._preBootMainScaled) {
            state._preBootMainScaled = false;
            try {
                if (G.cc && cc.Director) {
                    var dir = cc.Director.getInstance();
                    var ms0 = (typeof dir.getSchedulerByIndex === 'function') ? dir.getSchedulerByIndex(0) : null;
                    if (ms0 && isValidObj(ms0)) {
                        var baseRate = (inst && inst.boost_state && typeof inst.boost_state.current_boost_rate === 'number')
                            ? inst.boost_state.current_boost_rate
                            : 1;
                        ms0.setTimeScale(baseRate);
                    }
                }
            } catch (_) {}
        }

        // Single-authority hooks on 1.0.885 BoostSchedulerState entry points (scheduler_manager.js:165, 175, 568)
        var origApplyBoostRate = proto.applyBoostRate;
        if (typeof origApplyBoostRate === 'function') {
            proto.applyBoostRate = function (rate) {
                if (!_smInApplyRate) {
                    var desired = getDesiredBoostRate();
                    if (desired != null) {
                        var args = Array.prototype.slice.call(arguments);
                        args[0] = desired;
                        return origApplyBoostRate.apply(this, args);
                    }
                }
                return origApplyBoostRate.apply(this, arguments);
            };
        } else {
            recordHookMissing('SchedulerManager', 'applyBoostRate');
            ok = false;
        }

        var origRestoreBoostRate = proto.restoreBoostRate;
        if (typeof origRestoreBoostRate === 'function') {
            proto.restoreBoostRate = function (rate) {
                if (!_smInApplyRate) {
                    var desired = getDesiredBoostRate();
                    if (desired != null) {
                        var args = Array.prototype.slice.call(arguments);
                        args[0] = desired;
                        return origRestoreBoostRate.apply(this, args);
                    }
                }
                return origRestoreBoostRate.apply(this, arguments);
            };
        } else {
            recordHookMissing('SchedulerManager', 'restoreBoostRate');
            ok = false;
        }

        var origResetAllTimeScale = proto.resetAllTimeScale;
        if (typeof origResetAllTimeScale === 'function') {
            proto.resetAllTimeScale = function () {
                var res = origResetAllTimeScale.apply(this, arguments);
                var desired = getDesiredBoostRate();
                if (desired != null && desired !== 1) {
                    applyBoostRateDirect(this, desired);
                }
                return res;
            };
        } else {
            recordHookMissing('SchedulerManager', 'resetAllTimeScale');
            ok = false;
        }

        if (ok) state.hooks.scheduler = true;
    }

    var _curtainCutinModeDepth = 0;
    var _activeCurtainLockDeferred = null;
    var _captureCurtainLockSleep = false;

    function installTssWallClockAccessors(fwInst, rawDtGetter) {
        if (!fwInst || fwInst.__smTssAccessorsInstalled) return;
        fwInst.__smTssAccessorsInstalled = true;
        var fields = ['tss_elapsed', 'tss_get_report_data2_elapsed'];
        for (var i = 0; i < fields.length; i++) {
            (function (fieldName) {
                var backingVal = (typeof fwInst[fieldName] === 'number') ? fwInst[fieldName] : 0;
                try {
                    Object.defineProperty(fwInst, fieldName, {
                        configurable: true,
                        enumerable: true,
                        get: function () { return backingVal; },
                        set: function (val) {
                            var ctx = rawDtGetter();
                            if (ctx.active && state.speed > 1.0 &&
                                typeof val === 'number' && val > backingVal && ctx.rawDt > 0) {
                                // Intercept scaled `this.tss_* = this.tss_* + v3` BEFORE the >= 5 / >= 60 threshold check!
                                backingVal = backingVal + ctx.rawDt;
                                return;
                            }
                            backingVal = val;
                        }
                    });
                } catch (_) {}
            })(fields[i]);
        }
    }

    function sleepWallClock(ms) {
        if (typeof G.sleep === 'function') {
            return G.sleep(ms);
        }
        return new Promise(function (resolve) {
            setTimeout(function () { resolve(ms); }, ms);
        });
    }

    function hookFrameworkModule(mod) {
        if (!mod || state.hooks.framework) return;
        var ok = true;
        var FramworkClass = mod.FramworkClass || (G.Framework && G.Framework.constructor);
        if (FramworkClass && FramworkClass.prototype && typeof FramworkClass.prototype.doAfterDraw === 'function') {
            var proto = FramworkClass.prototype;

            // Anti-Detection: Keep Xcent TSS heartbeat timers advancing by unscaled 1x wall-clock dt
            // BEFORE Framework.doAfterDraw checks `>= 5s` / `>= 60s` and resets to 0 (framework.js:192-238).
            var origAfterDraw = proto.doAfterDraw;
            var tssCtx = { active: false, rawDt: 0 };
            var getTssCtx = function () { return tssCtx; };
            proto.doAfterDraw = function () {
                installTssWallClockAccessors(this, getTssCtx);
                var rawDt = 0;
                try {
                    if (G.cc && cc.Director) {
                        rawDt = cc.Director.getInstance().getDeltaTime();
                    }
                } catch (_) {}
                tssCtx.active = true;
                tssCtx.rawDt = (typeof rawDt === 'number' && rawDt > 0) ? rawDt : 0;
                try {
                    return origAfterDraw.apply(this, arguments);
                } finally {
                    tssCtx.active = false;
                    tssCtx.rawDt = 0;
                }
            };
        } else {
            recordHookMissing('Framework', 'doAfterDraw');
            ok = false;
        }

        // Scoped timeSleep control:
        //   1) CURTAIN cutin LOCK_CUTIN release binding (exact 1:1 FrameworkFlags push/pop balance)
        //   2) Wall-clock preservation for BattleLogic 10s/3s watchdogs (waitForPendingActionDisplays / MainPhaseAutoAvailable)
        //   3) Strictly ms > 55 compression for card/enemy/skill waits (preserving FRAME_RATE=16.67ms & 200x timeSleep(50) safety loops!)
        if (typeof G.timeSleep === 'function') {
            if (!G.timeSleep.__smHooked) {
                var origTimeSleep = G.timeSleep;
                var wrappedTimeSleep = function (ms, owner) {
                    if (_captureCurtainLockSleep && _activeCurtainLockDeferred) {
                        _captureCurtainLockSleep = false;
                        return _activeCurtainLockDeferred.promise;
                    }
                    if (typeof ms === 'number') {
                        if (ms === 100 && getEffectiveSpeed() > 1.0) {
                            if (state.wallClockWatchdogDepth > 0) {
                                return sleepWallClock(ms);
                            }
                            if (state.mainPhaseAutoWatchdogDepth > 0) {
                                try {
                                    var bs = state.refs.BattleStageInst;
                                    var lg = bs && bs.logic;
                                    if (lg && typeof lg.getCurrActionBlockAll === 'function' &&
                                        lg.getCurrActionBlockAll().length === 0) {
                                        return sleepWallClock(ms);
                                    }
                                } catch (_) {}
                            }
                        }
                        if (ms > 55) {
                            if (state.cardWaitSkipDepth > 0 && shouldSkipCardWait()) {
                                return origTimeSleep.call(this, 1, owner);
                            }
                            if (state.enemyEnterSkipDepth > 0 && shouldSkipAnimMode1()) {
                                return origTimeSleep.call(this, 1, owner);
                            }
                            if (state.mode1SkillSkipDepth > 0 && shouldSkipAnimMode1()) {
                                return origTimeSleep.call(this, 1, owner);
                            }
                        }
                    }
                    return origTimeSleep.apply(this, arguments);
                };
                wrappedTimeSleep.__smHooked = true;
                G.timeSleep = wrappedTimeSleep;
            }
        } else {
            recordHookMissing('globalThis', 'timeSleep');
            ok = false;
        }

        if (ok) state.hooks.framework = true;
    }

    function hookEffectModule(mod) {
        if (!mod || state.hooks.effect) return;
        var Effect = mod.Effect;
        if (!Effect || typeof Effect.playCutin !== 'function') {
            recordHookMissing('Effect', 'playCutin');
            return;
        }
        var origPlayCutin = Effect.playCutin;
        Effect.playCutin = function () {
            // Mode 1: Skip facial/collapse/story WebP cutins without setting LOCK_CUTIN or spawning
            // full-screen touch-blocking webp_block_widget_widget (callers safely handle undefined via ?.getPlayTime() ?? 0)
            if (shouldSkipAnimMode1()) {
                return undefined;
            }
            // Only scale wall-clock CURTAIN cutins (aninode_component_united.js:2216-2250);
            // NEVER patch getPlayTime() for TRANSPARENT cutins (which await scaled timeSleep(getPlayTime())
            // at L2064 and would suffer N*N double-truncation!).
            var inCurtain = (_curtainCutinModeDepth > 0 && getEffectiveSpeed() > 1.0);
            var cutin;
            if (inCurtain && _activeCurtainLockDeferred) {
                _captureCurtainLockSleep = true;
                try {
                    cutin = origPlayCutin.apply(this, arguments);
                } finally {
                    _captureCurtainLockSleep = false;
                }
            } else {
                cutin = origPlayCutin.apply(this, arguments);
            }
            if (cutin && inCurtain && !cutin.__smCutinScaled) {
                cutin.__smCutinScaled = true;
                if (typeof cutin.getPlayTime === 'function') {
                    var origGetPlayTime = cutin.getPlayTime;
                    cutin.getPlayTime = function () {
                        var rawMs = origGetPlayTime.apply(this, arguments);
                        var eff = Math.max(1.0, getEffectiveSpeed());
                        return (typeof rawMs === 'number') ? (rawMs / eff) : rawMs;
                    };
                }
                if (typeof cutin.update === 'function') {
                    var origCutinUpdate = cutin.update;
                    cutin.update = function (dt) {
                        var eff = Math.max(1.0, getEffectiveSpeed());
                        return origCutinUpdate.call(this, (typeof dt === 'number') ? (dt * eff) : dt);
                    };
                }
            }
            return cutin;
        };
        state.hooks.effect = true;
    }

    function compressActionDurationTree(act, dur) {
        if (!act || act.dont_terminate) return;
        if (typeof act.duration === 'number' && act.duration > 0.02 && act.duration <= 3.0) {
            act.duration = dur;
        }
        // Only traverse Action_TARGET (.changed_target !== undefined), never Action_REPEATFOREVER!
        if (act.child && act.changed_target !== undefined) {
            compressActionDurationTree(act.child, dur);
        }
        if (Array.isArray(act.childs)) {
            for (var i = 0; i < act.childs.length; i++) {
                compressActionDurationTree(act.childs[i], dur);
            }
        }
    }

    function hookActionManagerModule(mod) {
        if (!mod || state.hooks.actionManager) return;
        var cls = mod.ActionManagerClass || (mod.ActionManager && mod.ActionManager.constructor);
        if (!cls || !cls.prototype) {
            recordHookMissing('ActionManager', 'prototype');
            return;
        }
        var proto = cls.prototype;
        var ActionBase = mod.ActionBase;
        var ok = true;

        // 1) Zero-copy fix for vanilla S^2 double-scaling bug in ActionManager.update (action_manager.js:148):
        //    Bracket origUpdate with current scheduler scale and normalize top-level resource-scheduled
        //    ActionBase.update(dt) by dividing out _amCurScale (also fixes vanilla Boost 2x / Chaos 5x!).
        var _amInUpdate = false;
        var _amCurScale = 1;
        var _amDirSched = null;
        var _amActDepth = 0;

        var origUpdate = proto.update;
        if (typeof origUpdate === 'function') {
            proto.update = function (scaledDt) {
                var rawDt = 0;
                var dirSched = null;
                try {
                    if (G.cc && cc.Director) {
                        var dir = cc.Director.getInstance();
                        rawDt = dir.getDeltaTime();
                        dirSched = dir.getScheduler();
                    }
                } catch (_) {}
                var curScale = 1;
                if (typeof scaledDt === 'number' && scaledDt > 0 && typeof rawDt === 'number' && rawDt > 0) {
                    curScale = scaledDt / rawDt;
                } else {
                    try {
                        var sm = state.refs.SchedulerManager || G.SchedulerManager;
                        var curS = (sm && typeof sm.getCurrentCCScheduler === 'function') ? sm.getCurrentCCScheduler() : dirSched;
                        if (curS && typeof curS.getTimeScale === 'function') curScale = curS.getTimeScale();
                    } catch (_) {}
                }
                var prevIn = _amInUpdate;
                var prevScale = _amCurScale;
                var prevDir = _amDirSched;
                _amInUpdate = true;
                _amCurScale = (typeof curScale === 'number' && isFinite(curScale) && curScale > 0) ? curScale : 1;
                _amDirSched = dirSched;
                try {
                    return origUpdate.apply(this, arguments);
                } finally {
                    _amInUpdate = prevIn;
                    _amCurScale = prevScale;
                    _amDirSched = prevDir;
                }
            };
        } else {
            recordHookMissing('ActionManager', 'update');
            ok = false;
        }

        if (ActionBase && ActionBase.prototype && typeof ActionBase.prototype.update === 'function') {
            if (!ActionBase.prototype.update.__smActionScaleFixed) {
                var origActUpdate = ActionBase.prototype.update;
                var wrappedActUpdate = function (dt) {
                    var adjDt = dt;
                    if (_amInUpdate && _amActDepth === 0 && this.scheduler && this.scheduler !== _amDirSched &&
                        typeof dt === 'number' && _amCurScale > 0 && Math.abs(_amCurScale - 1) > 0.0001) {
                        adjDt = dt / _amCurScale;
                    }
                    _amActDepth++;
                    try {
                        return origActUpdate.call(this, adjDt);
                    } finally {
                        _amActDepth--;
                    }
                };
                wrappedActUpdate.__smActionScaleFixed = true;
                ActionBase.prototype.update = wrappedActUpdate;
            }
        } else {
            recordHookMissing('ActionBase', 'update');
            ok = false;
        }

        // 2) Mode 1: Compress non-looping custom UI tweens (including Action_SEQ/SPAWN & slide_in_ui recovery),
        //    never compressing minigame timelines/notes.
        var origAdd = proto.add;
        if (typeof origAdd === 'function') {
            proto.add = function (action, target, key, ignoreTs) {
                if (shouldSkipAnimMode1() && !isMiniGameScene() && action && !action.dont_terminate) {
                    var isSlideInRecovery = (typeof key === 'string' && key.indexOf('slide') >= 0 && key.indexOf('out') < 0);
                    if (!ignoreTs || isSlideInRecovery) {
                        compressActionDurationTree(action, 0.015);
                    }
                }
                return origAdd.apply(this, arguments);
            };
        } else {
            recordHookMissing('ActionManager', 'add');
            ok = false;
        }

        if (ok) state.hooks.actionManager = true;
    }

    function hookActionObjectsModule(mod) {
        if (!mod || state.hooks.actionObjects) return;
        var BezierMoveTo = mod.Action_BEZIER_MOVETO || G.Action_BEZIER_MOVETO;
        if (!BezierMoveTo || !BezierMoveTo.prototype || typeof BezierMoveTo.prototype.on_update !== 'function') {
            recordHookMissing('Action_BEZIER_MOVETO', 'on_update');
            return;
        }
        var origOnUpdate = BezierMoveTo.prototype.on_update;
        BezierMoveTo.prototype.on_update = function (scaledDt) {
            // DrawFx.bezierTrail constructs Action_BEZIER_MOVETO(..., true) with fixed_time = true,
            // which bypasses scaledDt and uses unscaled Director.getDeltaTime() (action_objects.js:1334-1339).
            if (this.fixed_time && (getEffectiveSpeed() > 1.0 || shouldSkipCardWait())) {
                this.fixed_time = false;
                try {
                    return origOnUpdate.call(this, scaledDt);
                } finally {
                    this.fixed_time = true;
                }
            }
            return origOnUpdate.apply(this, arguments);
        };
        state.hooks.actionObjects = true;
    }

    function hookDrawFxModule(mod) {
        if (!mod || state.hooks.drawFx) return;
        var DrawFx = mod.DrawFx || G.DrawFx;
        if (!DrawFx || typeof DrawFx.bezierTrail !== 'function') {
            recordHookMissing('DrawFx', 'bezierTrail');
            return;
        }
        var origBezierTrail = DrawFx.bezierTrail;
        DrawFx.bezierTrail = function (arg0) {
            if (arg0 && typeof arg0 === 'object' && shouldSkipCardWait()) {
                var opts = Object.assign({}, arg0);
                if (typeof opts.delay === 'number' && opts.delay > 0.015) {
                    opts.delay = 0.015;
                }
                if (shouldSkipAnimMode1() && typeof opts.duration === 'number' && opts.duration > 0.12) {
                    opts.duration = 0.12;
                }
                // Guard draw_fx.js:111-116: timeSleep(300) + cc.ScaleTo.create(trail_duration - 0.3, to_scale)
                if (opts.to_scale && typeof opts.duration === 'number' && opts.duration <= 0.35) {
                    opts.vfx_scale = opts.to_scale;
                    opts.to_scale = undefined;
                }
                var args = Array.prototype.slice.call(arguments);
                args[0] = opts;
                return runWithDepth('cardWaitSkipDepth', origBezierTrail, this, args);
            }
            return origBezierTrail.apply(this, arguments);
        };
        state.hooks.drawFx = true;
    }

    function hookUILoaderModule(mod) {
        if (!mod || state.hooks.uiLoader) return;
        var UILoader = mod.UILoader;
        if (!UILoader || typeof UILoader.load_timeline !== 'function') {
            recordHookMissing('UILoader', 'load_timeline');
            return;
        }

        var origLoadTimeline = UILoader.load_timeline;
        UILoader.load_timeline = function () {
            var tl = origLoadTimeline.apply(this, arguments);
            if (tl && !tl.__smWrapped) {
                tl.__smWrapped = true;
                if (typeof tl.getTimeSpeed === 'function') {
                    try {
                        var initSpd = tl.getTimeSpeed();
                        if (typeof initSpd === 'number' && initSpd > 0) tl._smBaseTimeSpeed = initSpd;
                    } catch (_) {}
                }
                if (typeof tl.gotoFrameAndPlay === 'function') {
                    var origGoto = tl.gotoFrameAndPlay;
                    tl.gotoFrameAndPlay = function () {
                        // Cocos ActionTimeline::gotoFrameAndPlay defaults loop = true unless final arg === false.
                        var isLoop = !(arguments.length >= 2 && arguments[arguments.length - 1] === false);
                        if (typeof this.setTimeSpeed === 'function') {
                            var baseSpd = (typeof this._smBaseTimeSpeed === 'number' && this._smBaseTimeSpeed > 0) ? this._smBaseTimeSpeed : 1;
                            try { this.setTimeSpeed((shouldSkipAnimMode1() && !isMiniGameScene() && !isLoop) ? 16 : baseSpd); } catch (_) {}
                        }
                        return origGoto.apply(this, arguments);
                    };
                }
                if (typeof tl.play === 'function') {
                    var origPlay = tl.play;
                    tl.play = function (animName, loop) {
                        var isLoop = (loop !== false);
                        if (typeof this.setTimeSpeed === 'function') {
                            var baseSpd = (typeof this._smBaseTimeSpeed === 'number' && this._smBaseTimeSpeed > 0) ? this._smBaseTimeSpeed : 1;
                            try { this.setTimeSpeed((shouldSkipAnimMode1() && !isMiniGameScene() && !isLoop) ? 16 : baseSpd); } catch (_) {}
                        }
                        return origPlay.apply(this, arguments);
                    };
                }
            }
            return tl;
        };

        state.hooks.uiLoader = true;
    }

    // Increment state[depthKey] BEFORE invoking fn so synchronous calls prior to the first await
    // inside async methods (e.g. fatal_end, waveEnter, onAfterEnter, useCardProcess) see depth > 0!
    function runWithDepth(depthKey, fn, ctx, args) {
        state[depthKey]++;
        var res;
        try {
            res = fn.apply(ctx, args);
        } catch (err) {
            if (state[depthKey] > 0) state[depthKey]--;
            throw err;
        }
        if (res && typeof res.then === 'function') {
            var dec = function () {
                if (state[depthKey] > 0) state[depthKey]--;
            };
            res.then(dec, dec);
        } else {
            if (state[depthKey] > 0) state[depthKey]--;
        }
        return res;
    }

    function isHandCardLayerVisible() {
        try {
            if (G.SceneManager && typeof G.SceneManager.getSceneLayer === 'function') {
                var layer = G.SceneManager.getSceneLayer(SCENE_LAYER_HAND_CARD);
                if (layer && isValidObj(layer) && typeof layer.isVisible === 'function') {
                    return !!layer.isVisible();
                }
            }
        } catch (_) {}
        return true;
    }

    function shouldSuppressMode1SlideOut(stage, arg0) {
        if (!shouldSkipAnimMode1() || state.mode1SkillSkipDepth <= 0) return false;
        if (!stage || stage.terminated || stage.fatal_end || stage.is_game_end ||
            stage.victory_occurred || stage.victory_occured || stage._smTerminalSlideOutDepth > 0) {
            return false;
        }
        if (stage.logic && stage.logic.work_table && stage.logic.work_table.game_end) return false;
        if ((G.StoryManager && G.StoryManager.curr_story) ||
            (G.TutorialSceneManager && G.TutorialSceneManager.is_during_force_preset_cinematic)) {
            return false;
        }
        if (arg0 && (arg0.reward_flag || arg0.fatal || arg0.pre_lose || arg0.from_force_preset)) return false;
        return true;
    }

    // Strict guard before releasing raw deck_ui._blocked (NEVER inspect synthetic getter deck_ui.blocked,
    // which conflates AUTO_LOCKED / BATTLE_EXECUTION_ERROR_LOCKED; battle_deck_ui.js:351-353).
    function canSafelyReleaseDeckBlock(stage) {
        if (!stage || stage.terminated || stage.fatal_end || stage.is_game_end ||
            stage.victory_occurred || stage.victory_occured ||
            stage.fatal_slide_out || stage.block_slide_in ||
            stage.execution_error_locked || stage._execution_error_locked) {
            return false;
        }
        var deckUi = stage.deck_ui;
        if (!deckUi || deckUi.deckUIblock) return false;
        var logic = stage.logic;
        if (logic) {
            if (logic._enemy_turn || logic.enemy_turn ||
                logic.during_turnover || logic.confirming_turnover || logic.turn_over_result_pending) {
                return false;
            }
            var wt = logic.work_table;
            if (wt && (wt.game_end || Number(wt.action_tutorial) > 0)) {
                return false;
            }
        }
        if (deckUi.during_turn_over) return false;
        var autoSys = state.refs.AutoSystem || G.AutoSystem;
        if (autoSys && autoSys.during_auto) return false;
        return true;
    }

    // Cohesive, idempotent post-process for Mode 1 skill-path / already-IDLE slideIn early returns.
    // Consolidates BattleStage.finishSlideInTransition invariants + EP skill bar drift sync +
    // strictly guarded raw deck_ui._blocked release without triggering 500ms slide animations or blink.
    function runMode1SlideInPostProcess(stage, arg0) {
        if (!stage || stage.terminated || stage.fatal_end || stage.fatal_slide_out || stage.block_slide_in) {
            return;
        }
        var onlyDmg = !!(arg0 && arg0.only_damage_ui);
        var beforeStart = !!(arg0 && arg0.is_before_battle_start);
        var isVictory = !!(stage.victory_occurred || stage.victory_occured);
        var tutorialLocked = !!(
            (stage.deck_ui && stage.deck_ui.deckUIblock) ||
            (stage.logic && stage.logic.work_table && Number(stage.logic.work_table.action_tutorial) > 0)
        );

        if (!onlyDmg) {
            try {
                if (G.TutorialSceneManager) {
                    G.TutorialSceneManager.is_during_force_preset_cinematic = false;
                }
            } catch (_) {}
        }

        stage.ui_state = STAGE_UI_IDLE;

        // 1. Unit touch unblock (battle_stage.js:15004), respecting tutorial UI lock
        if (!onlyDmg && !tutorialLocked && stage.unit_layout && typeof stage.unit_layout.setUnitTouchBlock === 'function') {
            try { stage.unit_layout.setUnitTouchBlock(false); } catch (_) {}
        }

        // 2. BattleStageUI post-process (battle_stage.js:15006), only when actually faded/hidden (avoid Action_FADEIN 0->255 blink)
        if (!onlyDmg && !isVictory && stage.stage_ui && isValidObj(stage.stage_ui)) {
            var hasPopup = !!(stage.deck_ui && stage.deck_ui.select_popup && isValidObj(stage.deck_ui.select_popup.root));
            if (!hasPopup && typeof stage.stage_ui.slideInPostProcess === 'function') {
                var needStagePost = !!stage.stage_ui.hideLog;
                if (!needStagePost && stage.stage_ui.battle_log && stage.stage_ui.battle_log.root &&
                    isValidObj(stage.stage_ui.battle_log.root) &&
                    typeof stage.stage_ui.battle_log.root.getOpacity === 'function' &&
                    stage.stage_ui.battle_log.root.getOpacity() < 255) {
                    needStagePost = true;
                }
                if (!needStagePost && stage.stage_ui.n_card_queue && isValidObj(stage.stage_ui.n_card_queue) &&
                    typeof stage.stage_ui.n_card_queue.getOpacity === 'function' &&
                    stage.stage_ui.n_card_queue.getOpacity() < 255) {
                    needStagePost = true;
                }
                if (!needStagePost && stage.stage_ui.monster_card_cfx && isValidObj(stage.stage_ui.monster_card_cfx) &&
                    typeof stage.stage_ui.monster_card_cfx.isVisible === 'function' &&
                    !stage.stage_ui.monster_card_cfx.isVisible()) {
                    needStagePost = true;
                }
                if (needStagePost) {
                    try { stage.stage_ui.slideInPostProcess(); } catch (_) {}
                }
            }
        }

        // 3. Deck UI post-process (battle_stage.js:15008-15010 & battle_deck_ui.js:9763-9773),
        //    strictly guarding raw `_blocked` release against enemy turn / turnover / game end / tutorial / error / AutoSystem.
        if (!onlyDmg && stage.deck_ui && isValidObj(stage.deck_ui)) {
            stage.deck_ui.is_partner_skill = false;
            if (typeof stage.deck_ui.setUIPosition === 'function') {
                try { stage.deck_ui.setUIPosition(); } catch (_) {}
            }
            if (arg0 == null || arg0.with_deck !== false) {
                if (stage.card_cfx_root && isValidObj(stage.card_cfx_root) &&
                    typeof stage.card_cfx_root.setVisible === 'function') {
                    try { stage.card_cfx_root.setVisible(true); } catch (_) {}
                }
                try {
                    if (G.SceneManager && typeof G.SceneManager.getSceneLayer === 'function') {
                        var handLayer = G.SceneManager.getSceneLayer(SCENE_LAYER_HAND_CARD);
                        if (handLayer && isValidObj(handLayer)) handLayer.setVisible(true);
                        var handFxLayer = G.SceneManager.getSceneLayer(SCENE_LAYER_HAND_CARD_EFFECT);
                        if (handFxLayer && isValidObj(handFxLayer)) handFxLayer.setVisible(true);
                    }
                } catch (_) {}
            }
            if (stage.deck_ui._blocked === true && canSafelyReleaseDeckBlock(stage)) {
                try {
                    if (typeof stage.deck_ui.setBlockFlag === 'function') {
                        stage.deck_ui.setBlockFlag(false);
                    } else {
                        stage.deck_ui._blocked = false;
                    }
                    if (stage.deck_ui.touch_layer_widget && isValidObj(stage.deck_ui.touch_layer_widget) &&
                        typeof stage.deck_ui.touch_layer_widget.setTouchEnabled === 'function') {
                        stage.deck_ui.touch_layer_widget.setTouchEnabled(true);
                    }
                } catch (_) {}
            }
        }

        // 4. Sync EP skill bar when slots drifted from authoritative ep_skill_deck[0..2]
        //    Guard matches vanilla BattleStageUI.slideIn (`!arg0?.is_before_battle_start`) + skips `only_damage_ui`.
        if (!beforeStart && !onlyDmg) {
            try {
                var epUI = stage.stage_ui && stage.stage_ui.ep_skill;
                var deck = stage.logic && stage.logic.work_table && stage.logic.work_table.ep_skill_deck;
                if (epUI && typeof epUI.initData === 'function' && Array.isArray(epUI.slots) && Array.isArray(deck)) {
                    var epDrifted = false;
                    for (var si = 0; si < 3; si++) {
                        var sl = epUI.slots[si];
                        var dk = deck[si] || null;
                        var sd = (sl && sl.skill_data) || null;
                        if (sl && sl.isUsed && sd !== dk) {
                            sl.isUsed = false; // Bypass BattleStageUIEpSkillSlot.setData same-(char_id,cost) early-return (e.g. REUSEABLE)
                            epDrifted = true;
                        }
                        if (!sd !== !dk) {
                            epDrifted = true;
                        } else if (sd && dk && (sd.card_id !== dk.card_id || sd.card_res_id !== dk.card_res_id || sd.char_id !== dk.char_id || sd.cost !== dk.cost)) {
                            epDrifted = true;
                        }
                    }
                    if (epDrifted) {
                        epUI.initData(deck, true, false, true);
                    }
                    if (typeof epUI.checkAvailable === 'function') {
                        epUI.checkAvailable();
                    }
                }
            } catch (_) {}
        }
    }

    function recoverBattleStageVisuals(stage) {
        if (!stage || stage.terminated || !isValidObj(stage.root_node)) return;
        try {
            var em = state.refs.EntityManager || G.EntityManager;
            if (em && typeof em.allEntityResumeShader === 'function') {
                em.allEntityResumeShader();
            }

            var isVictory = !!(stage.victory_occurred || stage.victory_occured);
            if (stage.map && isValidObj(stage.map) && !stage.fatal_end && !isVictory) {
                try { stage.map.setVisible(true); } catch (_) {}
                if (typeof stage.map.fadeInAllLayers === 'function') {
                    try { stage.map.fadeInAllLayers(0.05); } catch (_) {}
                }
            }

            var monsters = stage.monsters || (em && em.monsters);
            if (Array.isArray(monsters)) {
                for (var i = 0; i < monsters.length; i++) {
                    var m = monsters[i];
                    if (!m || !isValidObj(m)) continue;
                    var mDead = (typeof m.isDeathState === 'function' && m.isDeathState()) ||
                                m.client_death || (m.unit && m.unit.client_death);
                    if (mDead) continue;
                    if (m._hud_hide_reasons && typeof m._hud_hide_reasons.delete === 'function') {
                        m._hud_hide_reasons.delete(HUD_REASON_ANIM);
                        m._hud_hide_reasons.delete(HUD_REASON_CUTIN);
                        if (m._hud_hide_reasons.size === 0 && typeof m._applyHudVisible === 'function') {
                            m._applyHudVisible(true);
                        }
                    }
                    if (m.enter_complete !== false && m.render_pivot && isValidObj(m.render_pivot)) {
                        try { m.render_pivot.setVisible(true); } catch (_) {}
                    }
                }
            }

            var actorLists = [stage.team || (em && em.team)];
            if (em && typeof em.getGuestActors === 'function') {
                try {
                    var guests = em.getGuestActors();
                    if (Array.isArray(guests) && guests.length > 0) actorLists.push(guests);
                } catch (_) {}
            }
            for (var aIdx = 0; aIdx < actorLists.length; aIdx++) {
                var team = actorLists[aIdx];
                if (!Array.isArray(team)) continue;
                for (var j = 0; j < team.length; j++) {
                    var c = team[j];
                    if (!c || !isValidObj(c)) continue;
                    var cDead = (typeof c.isDeathState === 'function' && c.isDeathState());
                    if (cDead) continue;
                    if (c.aninode) {
                        c.aninode.ignore_timescale_flag = false;
                    }
                    if (c.render_pivot && isValidObj(c.render_pivot)) {
                        try { c.render_pivot.setVisible(true); } catch (_) {}
                    }
                    if (typeof c.setVisibleHUD === 'function') {
                        try {
                            c.setVisibleHUD(true, HUD_REASON_ANIM);
                            c.setVisibleHUD(true, HUD_REASON_CUTIN);
                        } catch (_) {}
                    }
                    if (c.unit && c.unit.info && c.unit.info.opacity === 0 && typeof c.changeOpacity === 'function') {
                        try { c.changeOpacity(255, 0.05); } catch (_) {}
                    }
                }
            }

            // Active non-terminal combat UI self-healing (never interferes with story, victory/fatal/end, error lock, or protected deck block)
            if (shouldSkipAnimMode1() && state.mode1SkillSkipDepth === 0 &&
                !stage.fatal_end && !isVictory && !stage.is_game_end &&
                !(stage.logic && stage.logic.work_table && stage.logic.work_table.game_end) &&
                !stage.execution_error_locked && !stage._execution_error_locked &&
                !stage.fatal_slide_out && !stage.block_slide_in &&
                !(G.StoryManager && G.StoryManager.curr_story) &&
                !(G.TutorialSceneManager && G.TutorialSceneManager.is_during_force_preset_cinematic)) {
                var stuckUi = (stage.ui_state === STAGE_UI_ONLY_TOTAL_DAMAGE ||
                               stage.ui_state === STAGE_UI_HIDE ||
                               stage.ui_state === STAGE_UI_SLIDE_OUT ||
                               !isHandCardLayerVisible());
                if (stuckUi && typeof stage._smOrigSlideIn === 'function') {
                    stage.__smSlideOutSuppressed = false;
                    var preserveRawBlock = !!(stage.deck_ui && stage.deck_ui._blocked === true && !canSafelyReleaseDeckBlock(stage));
                    var healPromise = runWithDepth('cardWaitSkipDepth', stage._smOrigSlideIn, stage, [{ force: true, slide_out_all: true }]);
                    if (healPromise && typeof healPromise.then === 'function') {
                        return healPromise.then(function () {
                            try {
                                if (preserveRawBlock && !canSafelyReleaseDeckBlock(stage) &&
                                    stage.deck_ui && typeof stage.deck_ui.setBlockFlag === 'function') {
                                    stage.deck_ui.setBlockFlag(true);
                                }
                            } catch (_) {}
                        });
                    }
                } else if (stage.__smSlideOutSuppressed) {
                    // Drain any unpaired suppressed slideOut (e.g. skill threw before broadcasting SLIDE_IN_UI)
                    stage.__smSlideOutSuppressed = false;
                    runMode1SlideInPostProcess(stage, { slide_out_all: true });
                }
            } else if (state.mode1SkillSkipDepth === 0 && stage.__smSlideOutSuppressed) {
                stage.__smSlideOutSuppressed = false;
            }
        } catch (_) {}
    }

    function hookBattleStageModule(mod) {
        if (!mod || state.hooks.battleStage) return;
        var BattleStage = mod.BattleStage;
        if (!BattleStage || !BattleStage.prototype) {
            recordHookMissing('BattleStage', 'prototype');
            return;
        }
        var proto = BattleStage.prototype;
        var ok = true;

        function mustFn(name) {
            if (typeof proto[name] !== 'function') {
                recordHookMissing('BattleStage', name);
                ok = false;
                return null;
            }
            return proto[name];
        }

        // Authoritative synchronous card dispatch tracking helpers (shared across BattleStage, BattleCardDeckUI & BattleLogic)
        // Track live BattleStage instance on Spark selection popups (Auto-Guard itself is now pure pull-based via PopupStore)
        var origProcSpark = mustFn('procActionSelectSpark');
        if (origProcSpark) {
            proto.procActionSelectSpark = async function () {
                state.refs.BattleStageInst = this;
                applyTimeScaleNow();
                try {
                    return await origProcSpark.apply(this, arguments);
                } finally {
                    applyTimeScaleNow();
                }
            };
        }

        var origProcRSpark = mustFn('procActionSelectRSpark');
        if (origProcRSpark) {
            proto.procActionSelectRSpark = async function () {
                state.refs.BattleStageInst = this;
                applyTimeScaleNow();
                try {
                    return await origProcRSpark.apply(this, arguments);
                } finally {
                    applyTimeScaleNow();
                }
            };
        }

        // Guard BattleStage.command(TRY_USE_CARD) & onUseCard early-return/deferral paths so
        // deck_ui.before_use_card_id never strands subsequent queued cards in waitLastCardResponse(100000).
        var origStageCommand = mustFn('command');
        if (origStageCommand) {
            proto.command = function (cmd, params) {
                state.refs.BattleStageInst = this;
                if (cmd === GAME_CMD_TRY_USE_CARD && params && params.card && params.card.id != null) {
                    var beforeCnt = this._smOnUseCardCount || 0;
                    var res = origStageCommand.apply(this, arguments);
                    if ((this._smOnUseCardCount || 0) === beforeCnt) {
                        releaseUnlaunchedCard(this.deck_ui, params.card.id);
                    }
                    return res;
                }
                return origStageCommand.apply(this, arguments);
            };
        }

        var origOnUseCard = mustFn('onUseCard');
        if (origOnUseCard) {
            proto.onUseCard = function (card) {
                state.refs.BattleStageInst = this;
                this._smOnUseCardCount = (this._smOnUseCardCount || 0) + 1;
                var lg = this.logic;
                var beforeUseCnt = (lg && lg._smUseCardCount) || 0;
                var res = origOnUseCard.apply(this, arguments);
                if (card && card.id != null && (!lg || ((lg._smUseCardCount || 0) === beforeUseCnt))) {
                    // Covers !this.logic early exit (battle_stage.js:5956) and Run Dice popup deferral (L5966)
                    releaseUnlaunchedCard(this.deck_ui, card.id);
                }
                return res;
            };
        }

        // Never suppress terminal SLIDE_OUT_UI during fatal attack or battle end
        // (onUseFatalAttack broadcasts SLIDE_OUT_UI before setting this.fatal_end=true, and battle_stage.js:4877 strips params.fatal!)
        var origOnUseFatalAttack = mustFn('onUseFatalAttack');
        if (origOnUseFatalAttack) {
            proto.onUseFatalAttack = async function () {
                state.refs.BattleStageInst = this;
                this._smTerminalSlideOutDepth = (this._smTerminalSlideOutDepth || 0) + 1;
                try {
                    return await origOnUseFatalAttack.apply(this, arguments);
                } finally {
                    this._smTerminalSlideOutDepth = Math.max(0, (this._smTerminalSlideOutDepth || 1) - 1);
                }
            };
        }

        var origOnBattleEnd = mustFn('onBattleEnd');
        if (origOnBattleEnd) {
            proto.onBattleEnd = async function () {
                state.refs.BattleStageInst = this;
                this._smTerminalSlideOutDepth = (this._smTerminalSlideOutDepth || 0) + 1;
                try {
                    return await origOnBattleEnd.apply(this, arguments);
                } finally {
                    this._smTerminalSlideOutDepth = Math.max(0, (this._smTerminalSlideOutDepth || 1) - 1);
                }
            };
        }

        // Mode 1 & Mode 2: Strip 550ms + 200ms card exhibit waits
        var origExhibit = mustFn('procUseSkillExhibit');
        if (origExhibit) {
            proto.procUseSkillExhibit = function () {
                state.refs.BattleStageInst = this;
                if (!shouldSkipCardWait()) {
                    return origExhibit.apply(this, arguments);
                }
                return runWithDepth('cardWaitSkipDepth', origExhibit, this, arguments);
            };
        }

        if (typeof proto.sleepExhibit === 'function') {
            var origSleepExhibit = proto.sleepExhibit;
            proto.sleepExhibit = async function () {
                if (shouldSkipCardWait()) {
                    return;
                }
                return origSleepExhibit.apply(this, arguments);
            };
        }

        // Mode 1 & Mode 2: Strip 300ms use-only skill wait
        var origUseOnly = mustFn('procUseSkillUseOnly');
        if (origUseOnly) {
            proto.procUseSkillUseOnly = function (owner, cardId, needWait) {
                state.refs.BattleStageInst = this;
                if (shouldSkipCardWait()) {
                    return origUseOnly.call(this, owner, cardId, false);
                }
                return origUseOnly.apply(this, arguments);
            };
        }

        // Mode 1 ONLY: Skip WebP cutin; Mode 2 keeps normal WebP cutin & vanilla locks
        var origCutinWebp = mustFn('playCutinWebp');
        if (origCutinWebp) {
            proto.playCutinWebp = function () {
                state.refs.BattleStageInst = this;
                if (shouldSkipAnimMode1()) {
                    return;
                }
                return origCutinWebp.apply(this, arguments);
            };
        }

        // Mode 1 ONLY: Explicitly pair combat-skill slideOut/slideOutInstant suppression with slideIn
        // so skills keep HUD visible without blindly swallowing non-skill STAGE_UI_NONE slideIns (e.g. Break-In
        // battle_stage.js:20808-20811, BattleStart L3992, Story L11063) or breaking arg0.force / fatal_slide_out!
        var origSlideOut = mustFn('slideOut');
        if (origSlideOut) {
            proto.slideOut = async function (arg0) {
                state.refs.BattleStageInst = this;
                if (shouldSuppressMode1SlideOut(this, arg0)) {
                    if ((this.ui_state === STAGE_UI_IDLE || this.ui_state === STAGE_UI_NONE ||
                         this.ui_state === STAGE_UI_SLIDE_IN) && isHandCardLayerVisible()) {
                        this.__smSlideOutSuppressed = true;
                    }
                    return;
                }
                this.__smSlideOutSuppressed = false;
                return origSlideOut.apply(this, arguments);
            };
        }

        var origSlideOutInstant = mustFn('slideOutInstant');
        if (origSlideOutInstant) {
            proto.slideOutInstant = function (arg0) {
                state.refs.BattleStageInst = this;
                if (shouldSuppressMode1SlideOut(this, arg0)) {
                    if ((this.ui_state === STAGE_UI_IDLE || this.ui_state === STAGE_UI_NONE ||
                         this.ui_state === STAGE_UI_SLIDE_IN) && isHandCardLayerVisible()) {
                        this.__smSlideOutSuppressed = true;
                    }
                    return;
                }
                this.__smSlideOutSuppressed = false;
                return origSlideOutInstant.apply(this, arguments);
            };
        }

        var origSlideIn = mustFn('slideIn');
        if (origSlideIn) {
            proto._smOrigSlideIn = origSlideIn;
            proto.slideIn = async function (arg0) {
                state.refs.BattleStageInst = this;
                var paired = !!this.__smSlideOutSuppressed;
                var handVis = isHandCardLayerVisible();

                if (this.fatal_slide_out || this.block_slide_in || this.terminated || this.fatal_end) {
                    this.__smSlideOutSuppressed = false;
                    return origSlideIn.apply(this, arguments);
                }

                // Handle mid-skill Mode 1 toggle OFF cleanly: if slideOut was suppressed earlier,
                // complete the paired slideIn post-process instead of letting origSlideIn no-op on IDLE.
                if (!shouldSkipAnimMode1()) {
                    if (paired) {
                        if (arg0 && arg0.only_damage_ui) {
                            return;
                        }
                        this.__smSlideOutSuppressed = false;
                        if (handVis && (this.ui_state === STAGE_UI_IDLE || this.ui_state === STAGE_UI_NONE || this.ui_state === STAGE_UI_SLIDE_IN)) {
                            runMode1SlideInPostProcess(this, arg0);
                            return;
                        }
                    }
                    this.__smSlideOutSuppressed = false;
                    return origSlideIn.apply(this, arguments);
                }

                var inSkill = (state.mode1SkillSkipDepth > 0);

                // 1. Never allow { only_damage_ui: true } (battle_stage.js:16341) to trap ui_state in ONLY_TOTAL_DAMAGE(4)
                //    (which sets deck_ui.setBlockFlag(true) and returns without slideInPostProcess).
                if (arg0 && arg0.only_damage_ui) {
                    if (inSkill || (paired && handVis && (this.ui_state === STAGE_UI_IDLE || this.ui_state === STAGE_UI_NONE))) {
                        // Preserve __smSlideOutSuppressed for the paired full SLIDE_IN_UI (battle_stage.js:16450/16490).
                        return;
                    }
                    this.__smSlideOutSuppressed = false;
                    var preserveRawBlock = !!(this.deck_ui && this.deck_ui._blocked === true && !canSafelyReleaseDeckBlock(this));
                    var onlyDmgPromise = runWithDepth('cardWaitSkipDepth', origSlideIn, this, [{ force: true, slide_out_all: true }]);
                    if (preserveRawBlock && onlyDmgPromise && typeof onlyDmgPromise.then === 'function') {
                        var selfStage = this;
                        return onlyDmgPromise.then(function () {
                            try {
                                if (!canSafelyReleaseDeckBlock(selfStage) &&
                                    selfStage.deck_ui && typeof selfStage.deck_ui.setBlockFlag === 'function') {
                                    selfStage.deck_ui.setBlockFlag(true);
                                }
                            } catch (_) {}
                        });
                    }
                    return onlyDmgPromise;
                }

                // 2. Explicit skill-path / paired-suppression fast exit (includes skill-internal showHandUI { force: true }):
                //    Non-skill STAGE_UI_NONE calls (e.g. Break-In battle_stage.js:20808-20811) are NEVER swallowed here!
                if ((inSkill || paired) && handVis &&
                    (this.ui_state === STAGE_UI_IDLE ||
                     (paired && (this.ui_state === STAGE_UI_NONE || this.ui_state === STAGE_UI_SLIDE_IN)))) {
                    this.__smSlideOutSuppressed = false;
                    runMode1SlideInPostProcess(this, arg0);
                    return;
                }

                // 3. Non-skill non-forced slideIn while already IDLE & visible (e.g. action_battle_continue L10019
                //    or post-wave-switch while UI stayed IDLE): vanilla origSlideIn hits L14951 and no-ops without
                //    running post-process; consolidate into the same guarded, idempotent PostProcess helper.
                if (!inSkill && !paired && !(arg0 && arg0.force) &&
                    this.ui_state === STAGE_UI_IDLE && handVis) {
                    runMode1SlideInPostProcess(this, arg0);
                    return;
                }

                // 4. All genuine slide-ins (Break-In STAGE_UI_NONE, BattleStart, PreBattle, Story,
                //    HIDE/SLIDE_OUT/ONLY_TOTAL_DAMAGE, and non-skill force:true): run vanilla origSlideIn under cardWaitSkipDepth.
                this.__smSlideOutSuppressed = false;
                return runWithDepth('cardWaitSkipDepth', origSlideIn, this, arguments);
            };
        }

        // Mode 1 ONLY: Scoped skill skip for Player, Supporter/Partner, Collapse-Recovery, Mercenary & Monster/AI
        var origPreProcess = mustFn('onUseSkillPreProcess');
        if (origPreProcess) {
            proto.onUseSkillPreProcess = function () {
                state.refs.BattleStageInst = this;
                if (!shouldSkipAnimMode1()) {
                    return origPreProcess.apply(this, arguments);
                }
                return runWithDepth('mode1SkillSkipDepth', origPreProcess, this, arguments);
            };
        }

        var origSupporterPre = mustFn('onSupporterUseSkillPreProcess');
        if (origSupporterPre) {
            proto.onSupporterUseSkillPreProcess = function () {
                state.refs.BattleStageInst = this;
                if (!shouldSkipAnimMode1()) {
                    return origSupporterPre.apply(this, arguments);
                }
                return runWithDepth('mode1SkillSkipDepth', origSupporterPre, this, arguments);
            };
        }

        var origProcSupporter = mustFn('procSupporterCardSkill');
        if (origProcSupporter) {
            proto.procSupporterCardSkill = async function () {
                state.refs.BattleStageInst = this;
                var wasMode1 = shouldSkipAnimMode1();
                if (wasMode1) state.mode1SkillSkipDepth++;
                try {
                    return await origProcSupporter.apply(this, arguments);
                } finally {
                    if (wasMode1) {
                        if (state.mode1SkillSkipDepth > 0) state.mode1SkillSkipDepth--;
                        await recoverBattleStageVisuals(this);
                    }
                }
            };
        }

        var origCollapseRecoveryCard = mustFn('playCollapseRecoveryCardAction');
        if (origCollapseRecoveryCard) {
            proto.playCollapseRecoveryCardAction = async function (owner, card) {
                state.refs.BattleStageInst = this;
                if (shouldSkipAnimMode1()) {
                    // Paired Mode 1 skip at action boundary (battle_stage.js:16631-16657):
                    // emit STOP_NOTICE for STRESS_PENALTY_NOTICE and clean up without creating unparented CommonCardUI.
                    try {
                        var nm = state.refs.IngameNoticeEventMod;
                        var em = state.refs.EventManagerMod;
                        if (nm && nm.IngameNoticeUIEventManager && nm.INGAME_NOTICE_UI_EVENT_TYPE && nm.IngameNoticeEvent) {
                            var cat = (em && em.EVENT_CATEGORY && em.EVENT_CATEGORY.INGAME_UI_EVENT) || 'INGAME_NOTICE_EVENT';
                            nm.IngameNoticeUIEventManager.emit(
                                nm.INGAME_NOTICE_UI_EVENT_TYPE.STOP_NOTICE,
                                new nm.IngameNoticeEvent(cat, { notice_type: nm.INGAME_NOTICE_UI_EVENT_TYPE.STRESS_PENALTY_NOTICE })
                            );
                        }
                    } catch (_) {}
                    if (owner && owner.aninode) {
                        owner.aninode.ignore_timescale_flag = false;
                    }
                    if (this.stage_ui && typeof this.stage_ui.removeCollapsePenaltyCard === 'function') {
                        try { this.stage_ui.removeCollapsePenaltyCard(); } catch (_) {}
                    }
                    return [];
                }
                return origCollapseRecoveryCard.apply(this, arguments);
            };
        }

        var origCollapsePenaltyCard = mustFn('playCollapsePenaltyCardAction');
        if (origCollapsePenaltyCard) {
            proto.playCollapsePenaltyCardAction = async function (owner, card) {
                state.refs.BattleStageInst = this;
                if (shouldSkipAnimMode1()) {
                    // Paired Mode 1 skip at action boundary (battle_stage.js:16659-16683):
                    // skips BOTH playPenaltyCardEffect and playPenaltyDissolve together so unparented v2.root
                    // is never autoreleased across timeSleep(733) before playPenaltyDissolve dereferences it!
                    if (owner && owner.aninode) {
                        owner.aninode.ignore_timescale_flag = false;
                    }
                    if (this.stage_ui && typeof this.stage_ui.removeCollapsePenaltyCard === 'function') {
                        try { this.stage_ui.removeCollapsePenaltyCard(); } catch (_) {}
                    }
                    return [];
                }
                return origCollapsePenaltyCard.apply(this, arguments);
            };
        }

        var origOnUseSkill = mustFn('onUseSkill');
        if (origOnUseSkill) {
            proto.onUseSkill = async function () {
                state.refs.BattleStageInst = this;
                var wasMode1 = shouldSkipAnimMode1();
                if (wasMode1) state.mode1SkillSkipDepth++;
                try {
                    return await origOnUseSkill.apply(this, arguments);
                } finally {
                    if (wasMode1) {
                        if (state.mode1SkillSkipDepth > 0) state.mode1SkillSkipDepth--;
                        await recoverBattleStageVisuals(this);
                    }
                }
            };
        }

        var origCallMercenary = mustFn('callMercenary');
        if (origCallMercenary) {
            proto.callMercenary = async function () {
                state.refs.BattleStageInst = this;
                var wasMode1 = shouldSkipAnimMode1();
                if (wasMode1) state.mode1SkillSkipDepth++;
                try {
                    return await origCallMercenary.apply(this, arguments);
                } finally {
                    if (wasMode1) {
                        if (state.mode1SkillSkipDepth > 0) state.mode1SkillSkipDepth--;
                        await recoverBattleStageVisuals(this);
                    }
                }
            };
        }

        var origOnUseAISkill = mustFn('onUseAISkill');
        if (origOnUseAISkill) {
            proto.onUseAISkill = async function (owner) {
                state.refs.BattleStageInst = this;
                var wasMode1 = shouldSkipAnimMode1();
                if (wasMode1) state.mode1SkillSkipDepth++;
                try {
                    return await origOnUseAISkill.apply(this, arguments);
                } finally {
                    if (wasMode1) {
                        if (state.mode1SkillSkipDepth > 0) state.mode1SkillSkipDepth--;
                        // Ensure curr_skill_action_command resets to "none" even when Spine stayed on idle (battle_stage.js:16240)
                        var realOwner = (owner && owner.master) ? owner.master : owner;
                        if (realOwner && isValidObj(realOwner) && typeof realOwner.onActionEnd === 'function') {
                            try { realOwner.onActionEnd(); } catch (_) {}
                        }
                        await recoverBattleStageVisuals(this);
                    }
                }
            };
        }

        // Mode 1 ONLY: Skip close-combat run-up while still returning units stranded in CLOSE_COMBAT / AREA_ATTACK
        var origReadyClose = mustFn('readyCloseCombat');
        if (origReadyClose) {
            proto.readyCloseCombat = async function (owner) {
                state.refs.BattleStageInst = this;
                if (shouldSkipAnimMode1()) {
                    if (owner && this.map &&
                        (owner.combat_style === COMBAT_STYLE_CLOSE_COMBAT || owner.combat_style === COMBAT_STYLE_AREA_ATTACK) &&
                        typeof owner.procEndCloseCombat === 'function') {
                        try { await owner.procEndCloseCombat(this.map); } catch (_) {}
                    }
                    return;
                }
                return origReadyClose.apply(this, arguments);
            };
        }

        // Mode 1 ONLY: Skip pre-skill windup motion & camera zoom while keeping target assignment
        var origPlayReady = mustFn('playPlayReadyAction');
        if (origPlayReady) {
            proto.playPlayReadyAction = async function (arg0) {
                state.refs.BattleStageInst = this;
                if (shouldSkipAnimMode1()) {
                    if (arg0 && arg0.owner && typeof this.setCurrentActionTargets === 'function') {
                        this.setCurrentActionTargets(arg0.owner);
                    }
                    return;
                }
                return origPlayReady.apply(this, arguments);
            };
        }

        // Mode 1 ONLY: Skip supporter split-screen camera animation while calling supportProcess
        var origSupporterCam = mustFn('playSupporterCameraAction');
        if (origSupporterCam) {
            proto.playSupporterCameraAction = async function (supporter) {
                state.refs.BattleStageInst = this;
                if (shouldSkipAnimMode1()) {
                    if (supporter && supporter.unit && typeof this.supportProcess === 'function') {
                        this.supportProcess(supporter.unit.res);
                    }
                    return;
                }
                return origSupporterCam.apply(this, arguments);
            };
        }

        // Mode 1 ONLY: Delegate onFinishUseSkill under mode1SkillSkipDepth (compresses timeSleep(65) > 55 -> 1ms
        // while preserving upstream checkCloseCombat, RANGE_COMBAT exclusion, track_skill_completion & doEndMotion)
        var origFinishSkill = mustFn('onFinishUseSkill');
        if (origFinishSkill) {
            proto.onFinishUseSkill = function () {
                state.refs.BattleStageInst = this;
                if (shouldSkipAnimMode1()) {
                    return runWithDepth('mode1SkillSkipDepth', origFinishSkill, this, arguments);
                }
                return origFinishSkill.apply(this, arguments);
            };
        }

        if (ok) state.hooks.battleStage = true;
    }

    function hookBattleStageUIModule(mod) {
        if (!mod || state.hooks.battleStageUI) return;
        var BattleStageUI = mod.BattleStageUI || G.BattleStageUI;
        if (!BattleStageUI || !BattleStageUI.prototype || typeof BattleStageUI.prototype.playPenaltyCardEffect !== 'function') {
            recordHookMissing('BattleStageUI', 'playPenaltyCardEffect');
            return;
        }
        var origPlayPenalty = BattleStageUI.prototype.playPenaltyCardEffect;
        BattleStageUI.prototype.playPenaltyCardEffect = async function (arg0) {
            // Mode 1: Skip BattleHelper.setBattleTimeScale(0) + 1500ms collapse card showcase (battle_stage_ui.js:2857-2911)
            // while preserving collapse_card lifecycle so removeCollapsePenaltyCard() cleans up without leaking CommonCardUI.
            if (shouldSkipAnimMode1()) {
                if (this.collapse_card && this.collapse_card.root && isValidObj(this.collapse_card.root)) {
                    if (typeof this.removeCollapsePenaltyCard === 'function') {
                        try { this.removeCollapsePenaltyCard(); } catch (_) {}
                    } else if (typeof this.collapse_card.root.ejectFromParent === 'function') {
                        try { this.collapse_card.root.ejectFromParent(); } catch (_) {}
                        this.collapse_card = undefined;
                    }
                }
                if (arg0) {
                    if (arg0.root && isValidObj(arg0.root)) {
                        if (typeof arg0.root.setVisible === 'function') {
                            try { arg0.root.setVisible(false); } catch (_) {}
                        }
                        // Ensure arg0.root is parented if called outside playCollapsePenaltyCardAction
                        // so Cocos autorelease cannot free it before removeCollapsePenaltyCard().
                        var host = this.n_collapse_card || this.root;
                        if (host && isValidObj(host) && typeof host.addChild === 'function' &&
                            (typeof arg0.root.getParent !== 'function' || !arg0.root.getParent())) {
                            try { host.addChild(arg0.root); } catch (_) {}
                        }
                    }
                    this.collapse_card = arg0;
                }
                return;
            }
            return origPlayPenalty.apply(this, arguments);
        };
        state.hooks.battleStageUI = true;
    }

    function hookBattleUnitLayoutModule(mod) {
        if (!mod || state.hooks.battleUnitLayout) return;
        var BattleUnitLayout = mod.BattleUnitLayout || G.BattleUnitLayout;
        if (!BattleUnitLayout || !BattleUnitLayout.prototype) {
            recordHookMissing('BattleUnitLayout', 'prototype');
            return;
        }
        var proto = BattleUnitLayout.prototype;
        var ok = true;

        function mustFn(name) {
            if (typeof proto[name] !== 'function') {
                recordHookMissing('BattleUnitLayout', name);
                ok = false;
                return null;
            }
            return proto[name];
        }

        // Mode 1: Prevent teammate fade-out & un-awaited procTeamCameraStart/Play zoom race (battle_stage.js:13582)
        var origEnterTeam = mustFn('enterTeamBattleView');
        if (origEnterTeam) {
            proto.enterTeamBattleView = function (arg0) {
                if (shouldSkipAnimMode1()) {
                    if (arg0) this.main_actor = arg0;
                    return;
                }
                return origEnterTeam.apply(this, arguments);
            };
        }

        var origTeamCamStart = mustFn('procTeamCameraStart');
        if (origTeamCamStart) {
            proto.procTeamCameraStart = async function () {
                if (shouldSkipAnimMode1()) return false;
                return origTeamCamStart.apply(this, arguments);
            };
        }

        var origTeamCamPlay = mustFn('procTeamCameraPlay');
        if (origTeamCamPlay) {
            proto.procTeamCameraPlay = async function () {
                if (shouldSkipAnimMode1()) return;
                return origTeamCamPlay.apply(this, arguments);
            };
        }

        // Mode 1: Skip Monster camera focus waits while keeping normal scaled camera in Mode 2 / pure speedup
        var enemyCamMethods = ['enterEnemyBattleView', 'procEnemyCameraStart', 'procEnemyCameraPlay'];
        for (var i = 0; i < enemyCamMethods.length; i++) {
            (function (mName) {
                var origFn = mustFn(mName);
                if (!origFn) return;
                proto[mName] = async function () {
                    if (shouldSkipAnimMode1()) return;
                    return origFn.apply(this, arguments);
                };
            })(enemyCamMethods[i]);
        }

        if (ok) state.hooks.battleUnitLayout = true;
    }

    function hookEntityEnemyModule(mod) {
        if (!mod || state.hooks.entityEnemy) return;
        var EntityEnemy = mod.EntityEnemy;
        if (!EntityEnemy || !EntityEnemy.prototype) {
            recordHookMissing('EntityEnemy', 'prototype');
            return;
        }
        var proto = EntityEnemy.prototype;
        var ok = true;

        function mustFn(name) {
            if (typeof proto[name] !== 'function') {
                recordHookMissing('EntityEnemy', name);
                ok = false;
                return null;
            }
            return proto[name];
        }

        var origEnter = mustFn('enter');
        if (origEnter) {
            proto.enter = function () {
                if (!shouldSkipAnimMode1()) return origEnter.apply(this, arguments);
                return runWithDepth('enemyEnterSkipDepth', origEnter, this, arguments);
            };
        }

        var origWaveEnter = mustFn('waveEnter');
        if (origWaveEnter) {
            proto.waveEnter = function () {
                if (!shouldSkipAnimMode1()) return origWaveEnter.apply(this, arguments);
                return runWithDepth('enemyEnterSkipDepth', origWaveEnter, this, arguments);
            };
        }

        var origEnterAnim = mustFn('enterWithAnimation');
        if (origEnterAnim) {
            proto.enterWithAnimation = function () {
                if (shouldSkipAnimMode1()) {
                    return runWithDepth('enemyEnterSkipDepth', origEnterAnim, this, [0, 0.01]);
                }
                return origEnterAnim.apply(this, arguments);
            };
        }

        var origAfterEnter = mustFn('onAfterEnter');
        if (origAfterEnter) {
            proto.onAfterEnter = function () {
                if (!shouldSkipAnimMode1()) return origAfterEnter.apply(this, arguments);
                return runWithDepth('enemyEnterSkipDepth', origAfterEnter, this, arguments);
            };
        }

        if (ok) state.hooks.entityEnemy = true;
    }

    function hookEntityManagerModule(mod) {
        if (!mod || state.hooks.entityManager) return;
        var em = mod.EntityManager || G.EntityManager;
        if (!em || typeof em.allEntityResumeShader !== 'function') {
            recordHookMissing('EntityManager', 'allEntityResumeShader');
            return;
        }
        state.refs.EntityManager = em;
        state.hooks.entityManager = true;
    }

    // -------------------------------------------------------------------------
    // Authoritative Synchronous Card Dispatch Barrier
    // Replaces pre-await snapshot heuristics in tryUseCard with exact in-flight
    // tracking across BattleCardDeckUI, BattleStage, and BattleLogic.useCard.
    // -------------------------------------------------------------------------
    function getLastInFlightCardId(deckUi) {
        if (!deckUi || !deckUi._smInFlightCardIds || deckUi._smInFlightCardIds.size === 0) return null;
        var last = null;
        deckUi._smInFlightCardIds.forEach(function (id) { last = id; });
        return last;
    }

    function markCardInFlight(deckUi, cardId) {
        if (!deckUi || cardId == null) return;
        if (!deckUi._smInFlightCardIds) deckUi._smInFlightCardIds = new Set();
        deckUi._smInFlightCardIds.delete(cardId);
        deckUi._smInFlightCardIds.add(cardId);
    }

    function clearCardInFlight(deckUi, cardId) {
        if (!deckUi || cardId == null || !deckUi._smInFlightCardIds) return;
        deckUi._smInFlightCardIds.delete(cardId);
    }

    function releaseUnlaunchedCard(deckUi, cardId) {
        if (!deckUi || cardId == null) return;
        clearCardInFlight(deckUi, cardId);
        var activeId = getLastInFlightCardId(deckUi);
        if (activeId != null && activeId !== cardId) {
            if (deckUi.before_use_card_id === cardId) {
                deckUi.before_use_card_id = activeId;
            }
            return;
        }
        var existing = (deckUi._response_card_map && typeof deckUi._response_card_map.get === 'function')
            ? deckUi._response_card_map.get(cardId)
            : undefined;
        if (deckUi.before_use_card_id === cardId) {
            if (!existing) {
                if (typeof deckUi.updateLastCardResponse === 'function') {
                    deckUi.updateLastCardResponse(cardId, true);
                } else {
                    deckUi._lastResponse = true;
                    if (deckUi._response_card_map && typeof deckUi._response_card_map.set === 'function') {
                        deckUi._response_card_map.set(cardId, true);
                    }
                }
            }
        } else if (deckUi._lastResponse === false && (!deckUi._smInFlightCardIds || deckUi._smInFlightCardIds.size === 0)) {
            if (typeof deckUi.updateLastCardResponse === 'function') {
                deckUi.updateLastCardResponse(cardId, true);
            } else {
                deckUi._lastResponse = true;
                if (deckUi._response_card_map && typeof deckUi._response_card_map.set === 'function') {
                    deckUi._response_card_map.set(cardId, true);
                }
            }
        }
    }

    function hookBattleDeckUIModule(mod) {
        if (!mod || state.hooks.battleDeckUI) return;
        var BattleCardDeckUI = mod.BattleCardDeckUI;
        if (!BattleCardDeckUI || !BattleCardDeckUI.prototype) {
            recordHookMissing('BattleCardDeckUI', 'prototype');
            return;
        }
        var proto = BattleCardDeckUI.prototype;
        var ok = true;

        // Mode 1 & Mode 2: Strip 200ms not_throw wait inside onFinishUseCard via its native `args.pause_sleep`
        // parameter (battle_deck_ui.js:3875, 4039) — avoids mutating `this.runQueuedTask` across the async
        // `await waitActionQueueTailForCard(id)` boundary and is safe under concurrent queued finishes.
        // (`useCardProcess` is wrapped independently below.)
        var origFinishCard = proto.onFinishUseCard;
        if (typeof origFinishCard === 'function') {
            proto.onFinishUseCard = function (id, to, args) {
                if (!shouldSkipCardWait()) {
                    return origFinishCard.apply(this, arguments);
                }
                if (args && args.not_throw) {
                    var origPauseSleep = args.pause_sleep;
                    var nextArgs = Object.assign({}, args, {
                        pause_sleep: function (ms) {
                            var sleepFn = (typeof origPauseSleep === 'function') ? origPauseSleep : G.timeSleep;
                            if (typeof sleepFn !== 'function') return Promise.resolve();
                            if (!shouldSkipCardWait()) return sleepFn.apply(this, arguments);
                            return runWithDepth('cardWaitSkipDepth', sleepFn, this, arguments);
                        }
                    });
                    return origFinishCard.call(this, id, to, nextArgs);
                }
                return origFinishCard.apply(this, arguments);
            };
        } else {
            recordHookMissing('BattleCardDeckUI', 'onFinishUseCard');
            ok = false;
        }

        // Mode 1 & Mode 2: Strip 306ms / 45ms / 100ms card discard/exhaust waits inside useCardProcess
        var origUseCardProc = proto.useCardProcess;
        if (typeof origUseCardProc === 'function') {
            proto.useCardProcess = function () {
                if (!shouldSkipCardWait()) {
                    return origUseCardProc.apply(this, arguments);
                }
                return runWithDepth('cardWaitSkipDepth', origUseCardProc, this, arguments);
            };
        } else {
            recordHookMissing('BattleCardDeckUI', 'useCardProcess');
            ok = false;
        }

        // Mode 1 & Mode 2: Compress blue-dot trail waits in moveWithTrail (battle_deck_ui.js:5356-5376)
        var origMoveWithTrail = proto.moveWithTrail;
        if (typeof origMoveWithTrail === 'function') {
            proto.moveWithTrail = function () {
                if (!shouldSkipCardWait()) {
                    return origMoveWithTrail.apply(this, arguments);
                }
                return runWithDepth('cardWaitSkipDepth', origMoveWithTrail, this, arguments);
            };
        } else {
            recordHookMissing('BattleCardDeckUI', 'moveWithTrail');
            ok = false;
        }

        // Authoritative in-flight card sync on updateLastCardResponse (battle_deck_ui.js:7514):
        // keeps before_use_card_id aligned on dispatch (arg1 === false) and clears on response (arg1 === true).
        var origUpdateLastCardResp = proto.updateLastCardResponse;
        if (typeof origUpdateLastCardResp === 'function') {
            proto.updateLastCardResponse = function (cardId, responded) {
                var res = origUpdateLastCardResp.apply(this, arguments);
                if (cardId != null) {
                    if (responded === false) {
                        markCardInFlight(this, cardId);
                        this.before_use_card_id = cardId;
                    } else if (responded) {
                        clearCardInFlight(this, cardId);
                    }
                }
                return res;
            };
        } else {
            recordHookMissing('BattleCardDeckUI', 'updateLastCardResponse');
            ok = false;
        }

        // Guard against vanilla 100s waitLastCardResponse deadlock (battle_deck_ui.js:7419-7552)
        // using authoritative _smInFlightCardIds (no stale pre-await snapshots across card_respones_queue!).
        var origTryUseCard = proto.tryUseCard;
        if (typeof origTryUseCard === 'function') {
            proto.tryUseCard = async function () {
                var useCard = this.selected_card;
                var card = useCard && useCard.card_ui && useCard.card_ui.card;
                var cardId = (card && card.id != null) ? card.id : null;
                var dispatched = false;
                try {
                    var res = await origTryUseCard.apply(this, arguments);
                    dispatched = (res === true);
                    return res;
                } finally {
                    if (!dispatched && cardId != null &&
                        (!useCard || typeof useCard.getState !== 'function' || useCard.getState() !== CARD_UI_STATE_USE)) {
                        releaseUnlaunchedCard(this, cardId);
                    }
                }
            };
        } else {
            recordHookMissing('BattleCardDeckUI', 'tryUseCard');
            ok = false;
        }

        if (ok) state.hooks.battleDeckUI = true;
    }

    function hookBattleLogicModule(mod) {
        if (!mod || state.hooks.battleLogic) return;
        var BattleLogic = mod.BattleLogic;
        if (!BattleLogic || !BattleLogic.prototype) {
            recordHookMissing('BattleLogic', 'prototype');
            return;
        }
        var proto = BattleLogic.prototype;
        var ok = true;

        // 1) Synchronously mark card in-flight on BattleLogic.useCard entry (closes the async window
        //    at battle_logic.js:3896-3947 before updateLastCardResponse(id, false)) and guarantee
        //    release in finally on execution_error_locked early return (L3893) or thrown requestCardUse (L4008).
        var origUseCard = proto.useCard;
        if (typeof origUseCard === 'function') {
            proto.useCard = async function (card) {
                this._smUseCardCount = (this._smUseCardCount || 0) + 1;
                var deckUi = this.stage && this.stage.deck_ui;
                var cardId = (card && card.id != null) ? card.id : null;
                if (deckUi && cardId != null) {
                    markCardInFlight(deckUi, cardId);
                }
                try {
                    return await origUseCard.apply(this, arguments);
                } finally {
                    if (deckUi && cardId != null && deckUi._smInFlightCardIds && deckUi._smInFlightCardIds.has(cardId)) {
                        releaseUnlaunchedCard(deckUi, cardId);
                    }
                }
            };
        } else {
            recordHookMissing('BattleLogic', 'useCard');
            ok = false;
        }

        // 2) Track battle state advancement to distinguish normal useCardAuto handoff to MainPhaseAutoAvailable
        //    from early-return/throw exits that leak this.autoLock = true (battle_logic.js:4125-4649).
        if (typeof proto.applyServerData === 'function') {
            var origApplyServerData = proto.applyServerData;
            proto.applyServerData = function () {
                this._smApplyServerDataSeq = (this._smApplyServerDataSeq || 0) + 1;
                return origApplyServerData.apply(this, arguments);
            };
        }
        if (typeof proto.turnOverWithoutButton === 'function') {
            var origTurnOverNoBtn = proto.turnOverWithoutButton;
            proto.turnOverWithoutButton = function () {
                this._smApplyServerDataSeq = (this._smApplyServerDataSeq || 0) + 1;
                return origTurnOverNoBtn.apply(this, arguments);
            };
        }

        var origUseCardAuto = proto.useCardAuto;
        if (typeof origUseCardAuto === 'function') {
            proto.useCardAuto = async function () {
                if (this.autoLock) {
                    return origUseCardAuto.apply(this, arguments);
                }
                var myGen = this._auto_generation;
                var seqBefore = this._smApplyServerDataSeq || 0;
                var threw = false;
                try {
                    return await origUseCardAuto.apply(this, arguments);
                } catch (err) {
                    threw = true;
                    throw err;
                } finally {
                    var didAdvance = (this._smApplyServerDataSeq || 0) !== seqBefore;
                    if ((threw || !didAdvance) && this.autoLock && this._auto_generation === myGen) {
                        this.autoLock = false;
                    }
                }
            };
        } else {
            recordHookMissing('BattleLogic', 'useCardAuto');
            ok = false;
        }

        // 3) Preserve wall-clock 100ms cadence for 10s waitForPendingActionDisplays & 3s MainPhaseAutoAvailable watchdogs
        var origWaitPending = proto.waitForPendingActionDisplays;
        if (typeof origWaitPending === 'function') {
            proto.waitForPendingActionDisplays = function () {
                return runWithDepth('wallClockWatchdogDepth', origWaitPending, this, arguments);
            };
        } else {
            recordHookMissing('BattleLogic', 'waitForPendingActionDisplays');
            ok = false;
        }

        var origProcCurrState = proto.procCurrState;
        if (typeof origProcCurrState === 'function') {
            proto.procCurrState = function () {
                if (this.curr_logic_state === LOGIC_STATE_MAIN_PHASE_AUTO_AVAILABLE) {
                    return runWithDepth('mainPhaseAutoWatchdogDepth', origProcCurrState, this, arguments);
                }
                return origProcCurrState.apply(this, arguments);
            };
        } else {
            recordHookMissing('BattleLogic', 'procCurrState');
            ok = false;
        }

        if (ok) state.hooks.battleLogic = true;
    }

    // Helper: Is a command name safe to strip body swing in Mode 1?
    function isSkippableCombatCommand(cmdName) {
        if (!cmdName || typeof cmdName !== 'string') return false;
        var lower = cmdName.toLowerCase();
        // Keep pure idle loops
        if (lower.endsWith('idle') && lower.indexOf('_to_') < 0) return false;
        // Keep death, groggy, summon, enter state transitions intact
        if (lower.indexOf('death') >= 0) return false;
        if (lower.indexOf('groggy') >= 0) return false;
        if (lower.indexOf('summon') >= 0 || lower.indexOf('enter') >= 0) return false;
        // Outside active skills, keep passive collapse / awaken state transitions intact;
        // inside active skills (mode1SkillSkipDepth > 0), allow skipping awaken/collapse ultimate skill motions!
        if (state.mode1SkillSkipDepth === 0) {
            if (lower.indexOf('collapse') >= 0) return false;
            if (lower.indexOf('awaken') >= 0) return false;
        }
        return true;
    }

    function tuneMode1EffectToken(tok) {
        if (!tok) return tok;
        tok.delay = (typeof tok.delay === 'number' && tok.delay > 0)
            ? Math.min(16, Math.floor(tok.delay / 80))
            : 0;
        tok.ignore_wait_pool = true;
        tok.wait_until_end = false;
        if (!tok.loop) {
            // Prevent b_idle_to_idle -> EffectComponent.skipEffects() (aninode_component_cfx.js:2136)
            // from killing newly spawned normal skill .cfx 2 frames later!
            // (EffectComponent.removeAll on death/battle-end ignores ignore_effect_skip, and .cfx auto-removes on finish.)
            tok.ignore_effect_skip = true;
            if (typeof tok.duration === 'number' && tok.duration > 120) {
                tok.duration = 120;
            }
        }
        return tok;
    }

    function cleanupLiveShaderPostProcess(sc, cmd, data) {
        if (!sc || !data || data.end_value == null || data.end_value > 0) return;
        var poolKey = SHADER_CMD_TO_POOL_KEY[cmd];
        if (!poolKey || !sc.post_process_pool) return;
        var pp = sc.post_process_pool[poolKey];
        if (!pp) return;
        try {
            var targetNode = null;
            if (cmd === 'fatal_glitch') {
                // fatal_glitch attaches to SceneManager.getFatalScreen(), NOT ROOT_NODE (aninode_component_shader.js:748)
                if (G.SceneManager && typeof G.SceneManager.getFatalScreen === 'function') {
                    targetNode = G.SceneManager.getFatalScreen();
                }
            } else {
                var gop = state.refs.GameObjectProvider || G.GameObjectProvider;
                if (gop && typeof gop.getObject === 'function') {
                    targetNode = gop.getObject('ROOT_NODE');
                }
                if (!targetNode && state.refs.BattleStageInst) {
                    targetNode = state.refs.BattleStageInst.root_node;
                }
            }
            if (targetNode && isValidObj(targetNode) && typeof targetNode.removePostProcess === 'function') {
                targetNode.removePostProcess(pp);
            } else if (typeof pp.setActive === 'function') {
                pp.setActive(false);
            }
        } catch (_) {}
        try { sc.post_process_pool[poolKey] = undefined; } catch (_) {}
    }

    function hookUnitedAndAnimationNode(animMod, unitedMod) {
        if (unitedMod && !state.hooks.unitedComponent) {
            var UnitedComponent = unitedMod.UnitedComponent;
            if (!UnitedComponent || !UnitedComponent.prototype) {
                recordHookMissing('UnitedComponent', 'prototype');
            } else {
                var uProto = UnitedComponent.prototype;
                var uOk = true;

                function mustUFn(name) {
                    if (typeof uProto[name] !== 'function') {
                        recordHookMissing('UnitedComponent', name);
                        uOk = false;
                        return null;
                    }
                    return uProto[name];
                }

                // Mode 1 & Mode 2: Remove hitstop freeze frames
                var origStop = mustUFn('stop');
                if (origStop) {
                    uProto.stop = async function () {
                        if (shouldSkipCardWait()) return;
                        return origStop.apply(this, arguments);
                    };
                }

                // Mode 1: Suppress slow-mo & camera shake using exact PRESET_COMMAND_STATE.END (7)
                // (Primary Mode 1 path intercepts slow in playTokenStartState via __smFastEnd so
                // tickUpdate:297 cannot overwrite END(7) back to DURING(3); keep direct-caller fallback.)
                var origSlow = mustUFn('slow');
                if (origSlow) {
                    uProto.slow = async function (data) {
                        if (shouldSkipAnimMode1()) {
                            if (data) {
                                data.__smFastEnd = true;
                                data.completed = true;
                                data.pending = false;
                                data.node_state = PRESET_STATE_END;
                            }
                            return;
                        }
                        return origSlow.apply(this, arguments);
                    };
                }

                var origShake = mustUFn('shake');
                if (origShake) {
                    uProto.shake = function (data) {
                        if (shouldSkipAnimMode1()) {
                            if (data) data.node_state = PRESET_STATE_END;
                            return;
                        }
                        return origShake.apply(this, arguments);
                    };
                }

                // Mode 1: Fast-complete async Cutin / SecondIllust / WebP / MP4 playback WITHOUT dropping
                // parent tokens from pending_token (preserving from_guid ON_COMPLETED / ON_START chains!)
                var fastAsyncMethods = ['playSecondIllust', 'playWebp'];
                for (var i = 0; i < fastAsyncMethods.length; i++) {
                    (function (mName) {
                        var origFn = mustUFn(mName);
                        if (!origFn) return;
                        uProto[mName] = async function () {
                            if (shouldSkipAnimMode1()) return;
                            return origFn.apply(this, arguments);
                        };
                    })(fastAsyncMethods[i]);
                }

                // Preserve MovieTransition curtain handoff in Mode 1 when active (aninode_component_united.js:2331-2361)
                var origPlayMP4 = mustUFn('playMP4');
                if (origPlayMP4) {
                    uProto.playMP4 = async function (token) {
                        if (shouldSkipAnimMode1()) {
                            try {
                                if (token && typeof this.shouldHandoffMovieCurtain === 'function' &&
                                    this.shouldHandoffMovieCurtain(token)) {
                                    var mtCls = state.refs.MovieTransition || G.MovieTransition;
                                    var gop = state.refs.GameObjectProvider || G.GameObjectProvider;
                                    var rootNode = (gop && typeof gop.getObject === 'function') ? gop.getObject('ROOT_NODE') : null;
                                    var mt = (mtCls && rootNode && typeof mtCls.get === 'function') ? mtCls.get(rootNode) : null;
                                    if (mt && typeof mtCls.finishMovie === 'function') {
                                        await mtCls.finishMovie(mt);
                                    }
                                }
                            } catch (_) {}
                            return;
                        }
                        return origPlayMP4.apply(this, arguments);
                    };
                }

                var origPlayCutin = mustUFn('playCutin');
                if (origPlayCutin) {
                    uProto.playCutin = async function () {
                        // Early-return before ON_PLAY_CUTIN_BY_COMMAND (same safe exit point as vanilla line 1959)
                        if (shouldSkipAnimMode1()) return;
                        return origPlayCutin.apply(this, arguments);
                    };
                }

                // Scope cutin wall-clock scaling STRICTLY to INGAME_CUTIN_MODE.CURTAIN (0),
                // leaving TRANSPARENT (1) single-scaled via playWebpWithoutBoost's scaled timeSleep (L2064)
                // and releasing Effect.playCutin's LOCK_CUTIN 1:1 on CURTAIN exit.
                var origPlayCutinPres = mustUFn('playCutinPresentation');
                if (origPlayCutinPres) {
                    uProto.playCutinPresentation = async function (resId, mode) {
                        if (shouldSkipAnimMode1()) return;
                        if (mode === INGAME_CUTIN_MODE_CURTAIN && getEffectiveSpeed() > 1.0) {
                            var resolveLock = null;
                            var lockPromise = new Promise(function (r) { resolveLock = r; });
                            var prevDeferred = _activeCurtainLockDeferred;
                            _activeCurtainLockDeferred = { promise: lockPromise, resolve: resolveLock };
                            _curtainCutinModeDepth++;
                            try {
                                return await origPlayCutinPres.apply(this, arguments);
                            } finally {
                                if (_curtainCutinModeDepth > 0) _curtainCutinModeDepth--;
                                _activeCurtainLockDeferred = prevDeferred;
                                if (resolveLock) resolveLock();
                            }
                        }
                        return origPlayCutinPres.apply(this, arguments);
                    };
                }

                // Mode 1: Tag skippable combat ANI tokens, then bypass playReservedAnimation in playTokenStartState
                // with duration = -1 so tickUpdate(L248) -> playTokenDuringState(L709) hits END(7) on the same tick!
                var origAddAni = mustUFn('addAnimationByCommand');
                if (origAddAni) {
                    uProto.addAnimationByCommand = function () {
                        var tok = origAddAni.apply(this, arguments);
                        if (shouldSkipAnimMode1() && tok && !tok.loop && isSkippableCombatCommand(tok.name)) {
                            tok.delay = 0;
                            tok.wait_until_end = false;
                            tok.__smSkipBody = true;
                        }
                        return tok;
                    };
                }

                var origPlayStart = mustUFn('playTokenStartState');
                if (origPlayStart) {
                    uProto.playTokenStartState = function (data, dt) {
                        if (shouldSkipAnimMode1() && data) {
                            var cmd = data.cmd;
                            // Mode 1: Route slow & all 10 async ShaderComponent tokens through __smFastEnd ->
                            // playTokenDuringState so tickUpdate:297 does not overwrite synchronous END(7)
                            // back to DURING(3) (which zombifies shader tokens for 60s waitForCommand/waitForTotalCommand).
                            if (cmd === 'slow' || MODE1_FAST_END_SHADER_CMDS[cmd]) {
                                if (MODE1_FAST_END_SHADER_CMDS[cmd]) {
                                    var sc = this.shader_component || (this.owner && this.owner.shader_component);
                                    cleanupLiveShaderPostProcess(sc, cmd, data);
                                }
                                data.__smFastEnd = true;
                                return false;
                            }
                            if (data.__smSkipBody && cmd === 'ani') {
                                if (typeof this.getTokensByTypes === 'function') {
                                    var prevAnis = this.getTokensByTypes(['ani']);
                                    if (Array.isArray(prevAnis)) {
                                        for (var k = 0; k < prevAnis.length; k++) {
                                            if (prevAnis[k] && prevAnis[k] !== data && prevAnis[k].node_state === PRESET_STATE_DURING) {
                                                prevAnis[k].node_state = PRESET_STATE_END;
                                            }
                                        }
                                    }
                                }
                                data.duration = -1;
                                data.skip_duration = -1;
                                return false;
                            }

                            var inSkill = (state.mode1SkillSkipDepth > 0);
                            var entity = this.owner && this.owner.entity;
                            var isActorPlayingSkill = !!(entity && entity.is_actor && entity.skill_count > 0);

                            // Fast-end camera path spines (camera_path/*.scsp) & camera motion tokens ONLY during
                            // active skills (or an actor's in-flight playSkill..finishSkill tail), never during
                            // non-skill actor cutscenes / stories / encounters / lobby cameras!
                            if (inSkill || isActorPlayingSkill) {
                                if (cmd === 'cam_spine' || cmd === 'cam_move' || cmd === 'cam_zoom' ||
                                    cmd === 'cam_rotate' || cmd === 'cam_track') {
                                    data.__smFastEnd = true;
                                    return false;
                                }
                            }

                            if (inSkill) {
                                // Keep actors inside slot_info.node & ground visible; never skip CHANGE_MODEL or BG_ANI(RESET)!
                                if (cmd === 'node_ani' || cmd === 'move') {
                                    data.__smFastEnd = true;
                                    return false;
                                }
                                if (cmd === 'bg_ani' && data.type !== 'RESET') {
                                    data.__smFastEnd = true;
                                    return false;
                                }
                                if (cmd === 'bg_blend' || cmd === 'color_blend') {
                                    if (typeof data.opacity === 'number' && data.opacity < 1) {
                                        data.__smFastEnd = true;
                                        return false;
                                    }
                                    data.interval = 0;
                                } else if (cmd === 'shadow') {
                                    data.duration = -1;
                                } else if (cmd === 'control_ani') {
                                    // Must be 1 (> 0), NEVER 0 (0 enters controlInfiniteAnimation full spine wait at L2334!)
                                    data.duration = 1;
                                }
                            }
                        }
                        return origPlayStart.apply(this, arguments);
                    };
                }

                var origPlayDuring = mustUFn('playTokenDuringState');
                if (origPlayDuring) {
                    uProto.playTokenDuringState = function (data, dt) {
                        if (data && data.__smFastEnd) {
                            delete data.__smFastEnd;
                            data.completed = true;
                            data.pending = false;
                            data.node_state = PRESET_STATE_END;
                            return;
                        }
                        return origPlayDuring.apply(this, arguments);
                    };
                }

                if (typeof uProto.startPreset === 'function') {
                    var origStartPreset = uProto.startPreset;
                    uProto.startPreset = function () {
                        this._smLastHitDelay = 0;
                        return origStartPreset.apply(this, arguments);
                    };
                }

                // Mode 1: Compress HIT / HIT_EX / EXIT delays -> instant damage & target hit VFX!
                var origAddHit = mustUFn('addHitData');
                if (origAddHit) {
                    uProto.addHitData = function (cmdName, hitObj, lastIdx, currIdx, opts) {
                        var tok = origAddHit.apply(this, arguments);
                        if (shouldSkipAnimMode1() && tok) {
                            var idx = (typeof currIdx === 'number' ? currIdx : 0);
                            if (idx === 0) this._smLastHitDelay = 0;
                            tok.delay = idx * 16;
                            tok.motion_delay = 0;
                            this._smLastHitDelay = Math.max(this._smLastHitDelay || 0, tok.delay);
                        }
                        return tok;
                    };
                }

                var origAddHitEx = mustUFn('addHitExData');
                if (origAddHitEx) {
                    uProto.addHitExData = function (cmdName, hitExObj, lastIdx, currIdx, subEvent, reaction) {
                        var tok = origAddHitEx.apply(this, arguments);
                        if (shouldSkipAnimMode1() && tok) {
                            var idx = (typeof currIdx === 'number' ? currIdx : 0);
                            if (idx === 0 && !(this._smLastHitDelay > 0)) this._smLastHitDelay = 0;
                            tok.delay = idx * 16;
                            tok.motion_delay = 0;
                            if (typeof tok.interval === 'number' && tok.interval > 16) {
                                tok.interval = 16;
                            }
                            var subCount = (Array.isArray(tok.subjects) && tok.subjects.length > 1) ? tok.subjects.length : 1;
                            var intervalMs = (typeof tok.interval === 'number' && tok.interval > 0) ? tok.interval : 0;
                            var span = tok.delay + (subCount - 1) * intervalMs;
                            this._smLastHitDelay = Math.max(this._smLastHitDelay || 0, span);
                        }
                        return tok;
                    };
                }

                var origAddExit = mustUFn('addExitEvent');
                if (origAddExit) {
                    uProto.addExitEvent = function (cmdName, delay) {
                        if (shouldSkipAnimMode1()) {
                            var exitDelay = Math.max(24, (this._smLastHitDelay || 0) + 16);
                            this._smLastHitDelay = 0;
                            return origAddExit.call(this, cmdName, exitDelay);
                        }
                        return origAddExit.apply(this, arguments);
                    };
                }

                // Mode 1: Spawn ALL normal skill & hit .cfx effects (compressed delay, non-blocking wait_pool,
                // protected against b_idle_to_idle -> skipEffects() premature 2-frame kill!)
                var origAddEff = mustUFn('addEffectData');
                if (origAddEff) {
                    uProto.addEffectData = function (data, preset) {
                        var tok = origAddEff.apply(this, arguments);
                        if (shouldSkipAnimMode1() && tok && preset && isSkippableCombatCommand(preset.name)) {
                            tuneMode1EffectToken(tok);
                        }
                        return tok;
                    };
                }

                var origAddEffCmd = mustUFn('addEffectDataByCommand');
                if (origAddEffCmd) {
                    uProto.addEffectDataByCommand = function (data, preset) {
                        var tok = origAddEffCmd.apply(this, arguments);
                        if (shouldSkipAnimMode1() && tok && (!preset || !preset.name || isSkippableCombatCommand(preset.name))) {
                            tuneMode1EffectToken(tok);
                        }
                        return tok;
                    };
                }

                // Mode 1: Suppress HUD hide events (ANINODE_SETTING_TYPE.HUD === 2, on === false) so monster/team
                // HUDs never strand 'ANIM_EVENT' in EntityEnemy._hud_hide_reasons
                var origSetting = mustUFn('setting');
                if (origSetting) {
                    uProto.setting = function (arg0) {
                        if (shouldSkipAnimMode1() && arg0 && arg0.type === SETTING_TYPE_HUD && arg0.on === false) {
                            return;
                        }
                        return origSetting.apply(this, arguments);
                    };
                }

                // Mode 1: Suppress map/entity darkening FadeIn while allowing FadeOut recovery
                var origDim = mustUFn('dim');
                if (origDim) {
                    uProto.dim = function (arg0) {
                        if (shouldSkipAnimMode1() && arg0 && arg0.type === 'FadeIn') {
                            return;
                        }
                        return origDim.apply(this, arguments);
                    };
                }

                // Mode 1: Compress awake/start & event/damage delays on enqueue; non-hit structural tokens
                // (setting, standby_on/action/off, bg_ani, dim, change_model, etc.) keep raw delays until
                // AnimationNode.sortTokens() applies strictly monotonic rank-based compression without 32ms saturation!
                var origAddToken = mustUFn('addToken');
                if (origAddToken) {
                    uProto.addToken = function (tok) {
                        if (shouldSkipAnimMode1() && tok && typeof tok.delay === 'number' && tok.delay > 0) {
                            var cmd = tok.cmd;
                            if (cmd === 'awake' || cmd === 'start') {
                                tok.delay = 0;
                            } else if (cmd === 'event' || cmd === 'damage') {
                                tok.delay = tok.from_guid
                                    ? Math.min(tok.delay, 8)
                                    : Math.min(16, Math.floor(tok.delay / 80));
                            } else if (tok.from_guid && cmd !== 'hit' && cmd !== 'hit_ex' && cmd !== 'exit') {
                                tok.delay = Math.min(tok.delay, 16);
                            }
                        }
                        return origAddToken.apply(this, arguments);
                    };
                }

                if (uOk) state.hooks.unitedComponent = true;
            }
        }

        if (animMod && !state.hooks.animationNode) {
            var AnimationNode = animMod.AnimationNode;
            if (!AnimationNode || !AnimationNode.prototype || typeof AnimationNode.prototype.waitForCommand !== 'function') {
                recordHookMissing('AnimationNode', 'waitForCommand');
            } else {
                var aProto = AnimationNode.prototype;
                var SKIP_SORT_RANK_CMDS = {
                    awake: true, start: true, hit: true, hit_ex: true, exit: true,
                    effect: true, effect_event: true, ani: true, event: true, damage: true,
                };
                if (typeof aProto.sortTokens === 'function') {
                    var origSortTokens = aProto.sortTokens;
                    aProto.sortTokens = function () {
                        var res = origSortTokens.apply(this, arguments);
                        if (shouldSkipAnimMode1() && this.united_component && Array.isArray(this.united_component.pending_token)) {
                            var pending = this.united_component.pending_token;
                            var delaySet = {};
                            var uniqueDelays = [];
                            for (var i = 0; i < pending.length; i++) {
                                var tok = pending[i];
                                if (!tok || tok.from_guid || SKIP_SORT_RANK_CMDS[tok.cmd]) continue;
                                if (typeof tok.delay === 'number' && tok.delay > 0 && !delaySet[tok.delay]) {
                                    delaySet[tok.delay] = true;
                                    uniqueDelays.push(tok.delay);
                                }
                            }
                            if (uniqueDelays.length > 0) {
                                uniqueDelays.sort(function (a, b) { return a - b; });
                                var rankMap = {};
                                for (var r = 0; r < uniqueDelays.length; r++) {
                                    rankMap[uniqueDelays[r]] = (r + 1) * 16;
                                }
                                for (var j = 0; j < pending.length; j++) {
                                    var t2 = pending[j];
                                    if (!t2 || t2.from_guid || SKIP_SORT_RANK_CMDS[t2.cmd]) continue;
                                    if (typeof t2.delay === 'number' && t2.delay > 0 && rankMap[t2.delay] !== undefined) {
                                        t2.delay = rankMap[t2.delay];
                                    }
                                }
                            }
                        }
                        return res;
                    };
                }

                var origWaitCmd = aProto.waitForCommand;
                aProto.waitForCommand = async function (preset, args) {
                    var elapsed = await origWaitCmd.apply(this, arguments);
                    if (shouldSkipAnimMode1() && this.united_component && Array.isArray(this.united_component.pending_token)) {
                        var deadline = Date.now() + 500;
                        while (Date.now() < deadline) {
                            if (!isValidObj(this)) break;
                            var pending = this.united_component.pending_token;
                            var hasCritical = false;
                            for (var i = 0; i < pending.length; i++) {
                                var t = pending[i];
                                if (!t || t.force_end || t.node_state >= PRESET_STATE_END) continue;
                                var c = t.cmd;
                                if (c === 'hit' || c === 'hit_ex' || c === 'damage' || c === 'event' ||
                                    c === 'setting' || c === 'exit' || c === 'change_model' || c === 'preset' ||
                                    c === 'standby_on' || c === 'standby_action' || c === 'standby_off' ||
                                    c === 'death' || (c === 'bg_ani' && t.type === 'RESET')) {
                                    hasCritical = true;
                                    break;
                                }
                            }
                            if (!hasCritical) break;
                            if (typeof G.waitForNextFrame === 'function') {
                                await G.waitForNextFrame();
                            } else {
                                break;
                            }
                        }
                        if (preset && typeof this.getCommandTotalDuration === 'function') {
                            try {
                                var totalDur = this.getCommandTotalDuration(preset);
                                if (typeof totalDur === 'number' && totalDur > elapsed) {
                                    return totalDur;
                                }
                            } catch (_) {}
                        }
                        return elapsed;
                    }
                    // Fix vanilla wall-clock vs game-time mismatch when speed > 1.0 (animation_node.js:1444-1453):
                    // prefer integrated scaled game-time united_component.total_wait_time * 1000.
                    var eff = getEffectiveSpeed();
                    if (eff > 1.0 && typeof elapsed === 'number' && elapsed > 0) {
                        var uWait = this.united_component && this.united_component.total_wait_time;
                        if (typeof uWait === 'number' && uWait > 0) {
                            return Math.round(uWait * 1000);
                        }
                        return Math.round(elapsed * eff);
                    }
                    return elapsed;
                };
                if (typeof aProto.endCommand === 'function') {
                    var origEndCmd = aProto.endCommand;
                    aProto.endCommand = function () {
                        if (this.united_component) {
                            this.united_component._smLastHitDelay = 0;
                        }
                        return origEndCmd.apply(this, arguments);
                    };
                }
                state.hooks.animationNode = true;
            }
        }
    }

    function hookEventComponentModule(mod) {
        if (!mod || state.hooks.eventComponent) return;
        var EventComponent = mod.EventComponent || G.EventComponent;
        if (!EventComponent || !EventComponent.prototype) {
            recordHookMissing('EventComponent', 'prototype');
            return;
        }
        var proto = EventComponent.prototype;
        var ok = true;

        var origFatalEnd = proto.fatal_end;
        if (typeof origFatalEnd === 'function') {
            proto.fatal_end = function () {
                if (!shouldSkipAnimMode1()) {
                    return origFatalEnd.apply(this, arguments);
                }
                return runWithDepth('mode1SkillSkipDepth', origFatalEnd, this, arguments);
            };
        } else {
            recordHookMissing('EventComponent', 'fatal_end');
            ok = false;
        }

        var origTrail = proto.trail;
        if (typeof origTrail === 'function') {
            proto.trail = function () {
                if (!shouldSkipCardWait()) {
                    return origTrail.apply(this, arguments);
                }
                return runWithDepth('cardWaitSkipDepth', origTrail, this, arguments);
            };
        } else {
            recordHookMissing('EventComponent', 'trail');
            ok = false;
        }

        if (ok) state.hooks.eventComponent = true;
    }

    function hookShaderComponentModule(mod) {
        if (!mod || state.hooks.shaderComponent) return;
        var ShaderComponent = mod.ShaderComponent;
        if (!ShaderComponent || !ShaderComponent.prototype) {
            recordHookMissing('ShaderComponent', 'prototype');
            return;
        }
        var proto = ShaderComponent.prototype;
        var ok = true;
        // All 10 async screen post-process loop methods (leaving synchronous entity shaders hologram/refract intact!)
        var ppMethods = [
            'rgb_shift',
            'speed_blur',
            'wave',
            'radial_rgb_blur',
            'screen_gray_scale',
            'screen_blur',
            'screen_noise',
            'fatal_glitch',
            'win_noise',
            'fatal_text',
        ];
        for (var i = 0; i < ppMethods.length; i++) {
            (function (mName) {
                var origFn = proto[mName];
                if (typeof origFn !== 'function') {
                    recordHookMissing('ShaderComponent', mName);
                    ok = false;
                    return;
                }
                proto[mName] = async function (tok) {
                    if (shouldSkipAnimMode1()) {
                        cleanupLiveShaderPostProcess(this, mName, tok);
                        if (tok) {
                            tok.__smFastEnd = true;
                            tok.completed = true;
                            tok.pending = false;
                            tok.node_state = PRESET_STATE_END;
                        }
                        return;
                    }
                    return origFn.apply(this, arguments);
                };
            })(ppMethods[i]);
        }
        if (ok) state.hooks.shaderComponent = true;
    }

    function hookPopupGuardModules(popupBaseMod, cardSelectBaseMod) {
        if (state.hooks.popupGuard) return;
        var ps = (popupBaseMod && popupBaseMod.PopupStore) || G.PopupStore;
        var base = (cardSelectBaseMod && cardSelectBaseMod.GameCardSelectUIBase) || G.GameCardSelectUIBase;
        if (ps) state.refs.PopupStore = ps;
        else recordHookMissing('PopupBase', 'PopupStore');
        if (base) state.refs.GameCardSelectUIBase = base;
        else recordHookMissing('GameCardSelectUIBase', 'GameCardSelectUIBase');
        if (ps && base) {
            state.hooks.popupGuard = true;
        }
    }

    function hookGameCardSelectUIModule(mod) {
        if (!mod || state.hooks.gameCardSelectUI) return;
        var GameCardSelectUI = mod.GameCardSelectUI;
        if (!GameCardSelectUI || typeof GameCardSelectUI.createNonbattleUI !== 'function') {
            recordHookMissing('GameCardSelectUI', 'createNonbattleUI');
            return;
        }
        var origCreateNonbattleUI = GameCardSelectUI.createNonbattleUI;
        GameCardSelectUI.createNonbattleUI = function (arg0) {
            // Strip FadeIn_1 transition on R_SPARK (0) & R_SPARK_AGAIN (2) card select popups
            // so non-cascading SkeletonBoneNode_v3 cards never freeze at low _displayedOpacity.
            if (arg0 && (arg0.ui_type === CARD_SELECT_UI_R_SPARK || arg0.ui_type === CARD_SELECT_UI_R_SPARK_AGAIN) &&
                arg0.transition_type == null) {
                arg0.transition_type = [];
            }
            return origCreateNonbattleUI.apply(this, arguments);
        };
        if (GameCardSelectUI.prototype && typeof GameCardSelectUI.prototype.load === 'function' &&
            !GameCardSelectUI.prototype.load.__smHooked) {
            var origLoad = GameCardSelectUI.prototype.load;
            var wrappedLoad = function () {
                var t = (this.args && this.args.ui_type != null)
                    ? this.args.ui_type
                    : (this.param && this.param.ui_type);
                if (t === CARD_SELECT_UI_R_SPARK || t === CARD_SELECT_UI_R_SPARK_AGAIN) {
                    this.transition_type = [];
                    if (this.param && typeof this.param === 'object') {
                        this.param.transition_type = [];
                    }
                }
                return origLoad.apply(this, arguments);
            };
            wrappedLoad.__smHooked = true;
            GameCardSelectUI.prototype.load = wrappedLoad;
        }
        state.hooks.gameCardSelectUI = true;
    }

    function hookGameCardSelectUIRSparkModule(mod) {
        if (!mod || state.hooks.gameCardSelectUIRSpark) return;
        var GameCardSelectUIRSpark = mod.GameCardSelectUIRSpark || G.GameCardSelectUIRSpark;
        if (!GameCardSelectUIRSpark || typeof GameCardSelectUIRSpark.createUI !== 'function') {
            recordHookMissing('GameCardSelectUIRSpark', 'createUI');
            return;
        }
        // Directly hook GameCardSelectUIRSpark.prototype.load (inherited by GameCardSelectUIMemory too!)
        // to unconditionally strip FadeIn_1 without a fragile global boolean flag.
        if (GameCardSelectUIRSpark.prototype &&
            typeof GameCardSelectUIRSpark.prototype.load === 'function' &&
            !GameCardSelectUIRSpark.prototype.load.__smHooked) {
            var origLoad = GameCardSelectUIRSpark.prototype.load;
            var wrappedLoad = function () {
                this.transition_type = [];
                if (this.param && typeof this.param === 'object') {
                    this.param.transition_type = [];
                }
                return origLoad.apply(this, arguments);
            };
            wrappedLoad.__smHooked = true;
            GameCardSelectUIRSpark.prototype.load = wrappedLoad;
        }
        var origCreateUI = GameCardSelectUIRSpark.createUI;
        GameCardSelectUIRSpark.createUI = function (arg0) {
            if (arg0 && arg0.transition_type == null) {
                arg0.transition_type = [];
            }
            return origCreateUI.apply(this, arguments);
        };
        state.hooks.gameCardSelectUIRSpark = true;
    }

    function hookMultiplayLobbyModule(mod, multiplayDefineMod) {
        if (!mod || state.hooks.multiplayLobby) return;
        var MultiplayLobby = mod.MultiplayLobby || G.MultiplayLobby;
        if (!MultiplayLobby || !MultiplayLobby.prototype || typeof MultiplayLobby.prototype.pollLoop !== 'function') {
            recordHookMissing('MultiplayLobby', 'pollLoop');
            return;
        }
        var pollMs = (multiplayDefineMod && typeof multiplayDefineMod.MULTIPLAY_POLL_INTERVAL_MS === 'number' &&
            multiplayDefineMod.MULTIPLAY_POLL_INTERVAL_MS > 0)
            ? multiplayDefineMod.MULTIPLAY_POLL_INTERVAL_MS
            : 3000;
        var proto = MultiplayLobby.prototype;
        // Replace ES-imported scaled timeSleep(3000) in pollLoop (multiplay_lobby.js:288-308) with
        // true wall-clock sleep so lobby polling stays at 1x cadence without freezing the whole lobby at 1x!
        proto.pollLoop = async function () {
            while (!this.terminated) {
                await sleepWallClock(pollMs);
                if (this.terminated) return;
                if (!this.owner || !isValidObj(this.owner.root)) {
                    if (typeof this.leave === 'function') {
                        this.leave();
                    }
                    return;
                }
                if (this.pending_count > 0) continue;
                if (this.state != null && Array.isArray(MultiplayLobby.POLL_PROGRESS_STATES) &&
                    MultiplayLobby.POLL_PROGRESS_STATES.indexOf(this.progress) < 0) {
                    continue;
                }
                await this.refresh();
            }
        };
        state.hooks.multiplayLobby = true;
    }

    function hookGameResDBInstance(rdb) {
        if (!rdb) return;
        state.refs.GameResDB = rdb;
        var proto = Object.getPrototypeOf(rdb) || rdb;
        if (proto && typeof proto.get === 'function' && !proto.get.__smT2SHooked) {
            var origGet = proto.get;
            var wrappedGet = function (tbl, key) {
                var res = origGet.apply(this, arguments);
                if (tbl === 'text' && res && typeof res === 'object' && typeof res.text === 'string') {
                    if (res.__smOrigText === undefined) {
                        res.__smOrigText = res.text;
                    }
                    res.text = shouldConvertT2S() ? convertT2S(res.__smOrigText) : res.__smOrigText;
                }
                return res;
            };
            wrappedGet.__smT2SHooked = true;
            proto.get = wrappedGet;
            state.hooks.t2s = true;
        }
    }

    function hookTextDictInstance(td) {
        if (!td) return;
        state.refs.TextDict = td;
        var proto = Object.getPrototypeOf(td) || td;
        if (proto && typeof proto.get === 'function' && !proto.get.__smT2SHooked) {
            var origTDGet = proto.get;
            var wrappedTDGet = function (key, check) {
                var out = origTDGet.apply(this, arguments);
                if (typeof out === 'string' && out.length > 0 && shouldConvertT2S()) {
                    return convertT2S(out);
                }
                return out;
            };
            wrappedTDGet.__smT2SHooked = true;
            proto.get = wrappedTDGet;
            state.hooks.t2s = true;
            if (td.text && typeof td.text.clear === 'function') {
                td.text.clear();
            }
        }
    }

    function setupLocalizationTraps() {
        if (G.GameResDB) {
            hookGameResDBInstance(G.GameResDB);
        } else {
            var _rdb = undefined;
            try {
                Object.defineProperty(G, 'GameResDB', {
                    configurable: true,
                    enumerable: true,
                    get: function () { return _rdb; },
                    set: function (val) {
                        _rdb = val;
                        hookGameResDBInstance(val);
                    }
                });
            } catch (_) {}
        }

        if (G.TextDict) {
            hookTextDictInstance(G.TextDict);
        } else {
            var _td = undefined;
            try {
                Object.defineProperty(G, 'TextDict', {
                    configurable: true,
                    enumerable: true,
                    get: function () { return _td; },
                    set: function (val) {
                        _td = val;
                        hookTextDictInstance(val);
                    }
                });
            } catch (_) {}
        }
    }

    function hookLocalizationExtraModules(resdbMod, textdictMod, mailMod, noticeMod, tooltipMod) {
        if (resdbMod && resdbMod.GameResDB) {
            hookGameResDBInstance(resdbMod.GameResDB);
        } else if (G.GameResDB) {
            hookGameResDBInstance(G.GameResDB);
        }

        if (textdictMod && textdictMod.TextDict) {
            hookTextDictInstance(textdictMod.TextDict);
        } else if (G.TextDict) {
            hookTextDictInstance(G.TextDict);
        }

        if (mailMod && mailMod.MailUtil && typeof mailMod.MailUtil.getLocalizedString === 'function' && !mailMod.MailUtil.getLocalizedString.__smT2SHooked) {
            var origMailLoc = mailMod.MailUtil.getLocalizedString;
            var wrappedMailLoc = function () {
                var out = origMailLoc.apply(this, arguments);
                return (typeof out === 'string' && shouldConvertT2S()) ? convertT2S(out) : out;
            };
            wrappedMailLoc.__smT2SHooked = true;
            mailMod.MailUtil.getLocalizedString = wrappedMailLoc;
        }

        if (noticeMod && noticeMod.NoticeRollingToast && typeof noticeMod.NoticeRollingToast.getLocalizedText === 'function' && !noticeMod.NoticeRollingToast.getLocalizedText.__smT2SHooked) {
            var origNoticeLoc = noticeMod.NoticeRollingToast.getLocalizedText;
            var wrappedNoticeLoc = function () {
                var out = origNoticeLoc.apply(this, arguments);
                return (typeof out === 'string' && shouldConvertT2S()) ? convertT2S(out) : out;
            };
            wrappedNoticeLoc.__smT2SHooked = true;
            noticeMod.NoticeRollingToast.getLocalizedText = wrappedNoticeLoc;
        }

        if (tooltipMod && tooltipMod.ToolTip) {
            state.refs.ToolTip = tooltipMod.ToolTip;
        }
        flushLocalizationCachesAndRefresh();
    }

    // -------------------------------------------------------------------------
    // Read-Only Battle / Network / Popup Error Diagnostic Logger
    // Persists structured JSONL to <writablePath>/battle_error_diag.jsonl (512KB cap)
    // Zero mutation to gamecore simulation, RNG, network payloads, or UI flow.
    // -------------------------------------------------------------------------
    var diagRefs = {
        ExecutionExchange: null,
    };
    var diagState = {
        recentQueries: [],
        lastConsoleErrSig: '',
        lastConsoleErrAt: 0,
        consoleHooked: false,
        eventsHooked: false,
    };
    var DIAG_MAX_BYTES = 524288;
    var DIAG_KEEP_BYTES = 262144;
    var DIAG_RECENT_MAX = 20;
    var DIAG_CONSOLE_INFO_RE = /\[MismatchDiff\]|\[RenderSync\]|\[ExecutionExchange\]|\[SkillTriggerLoop\]|\[Stage\]\s*restartGame|\[multi_battle_hash_diag\]|waitForActions delayed|waitForPendingActionDisplays|executeOnClient error|mismatch_battle_hash|Network Error/i;
    var DIAG_CONFIRM_ERR_RE = /mismatch|error|err:|系统|错误|錯誤|异常|異常|同步|不一致|服务器|伺服器|断开|斷開|重连|重連|重新|reload|timeout|超时|超時|fail/i;

    function resolveDiagDir() {
        var norm = function (p) {
            return String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');
        };
        try {
            if (G.cc && cc.FileUtils && typeof cc.FileUtils.getInstance === 'function') {
                var fu = cc.FileUtils.getInstance();
                if (fu && typeof fu.getWritablePath === 'function') {
                    var wp = norm(fu.getWritablePath() || '');
                    if (wp) return wp;
                }
            }
        } catch (_) {}
        return '';
    }

    function getDiagLogPath() {
        var dir = resolveDiagDir();
        return dir ? (dir + '/battle_error_diag.jsonl') : '';
    }

    function safeDiagStringify(val, maxLen) {
        var lim = maxLen || 1200;
        try {
            var seen = [];
            var s = JSON.stringify(val, function (k, v) {
                if (k === 'previewMap' || k === 'battle_logs' || k === 'client_log') return undefined;
                if (v && typeof v === 'object') {
                    if (seen.indexOf(v) >= 0) return '[Circular]';
                    if (seen.length > 64) return '[Truncated]';
                    seen.push(v);
                }
                return v;
            });
            if (typeof s !== 'string') s = String(val);
            return s.length > lim ? (s.slice(0, lim) + '...(trunc)') : s;
        } catch (_) {
            try {
                var fallback = String(val);
                return fallback.length > lim ? (fallback.slice(0, lim) + '...(trunc)') : fallback;
            } catch (__e) {
                return '[Unserializable]';
            }
        }
    }

    function captureStackTop(skipLines, maxLines) {
        try {
            var raw = String((new Error()).stack || '');
            var lines = raw.split('\n');
            return lines.slice(skipLines || 2, (skipLines || 2) + (maxLines || 8)).map(function (l) {
                return l.trim();
            }).join(' <- ');
        } catch (_) {
            return '';
        }
    }

    function appendDiagLog(entry) {
        try {
            var dir = resolveDiagDir();
            if (!dir || !G.cc || !cc.FileUtils) return false;
            var fu = cc.FileUtils.getInstance();
            if (!fu || typeof fu.writeStringToFile !== 'function') return false;
            if (typeof fu.isDirectoryExist === 'function' && !fu.isDirectoryExist(dir)) {
                if (typeof fu.createDirectory === 'function') fu.createDirectory(dir);
            }
            var logPath = dir + '/battle_error_diag.jsonl';
            var prev = '';
            if (typeof fu.isFileExist !== 'function' || fu.isFileExist(logPath)) {
                prev = fu.getStringFromFile(logPath) || '';
            }
            if (prev.length > DIAG_MAX_BYTES) {
                var cut = prev.slice(prev.length - DIAG_KEEP_BYTES);
                var nl = cut.indexOf('\n');
                prev = (nl >= 0) ? cut.slice(nl + 1) : cut;
            }
            var rec = Object.assign({
                ts: Date.now(),
                iso: new Date().toISOString(),
            }, entry || {});
            return !!fu.writeStringToFile(prev + safeDiagStringify(rec, 4096) + '\n', logPath);
        } catch (_) {
            return false;
        }
    }

    function summarizeQueryParams(params) {
        if (!params || typeof params !== 'object') return params;
        var out = {};
        var keys = ['cmd', 'turn', 'source_id', 'target_id', 'char_id', 'is_temp_ep_skill', 'option_select', 'auto', 'step', 'battle_hash', 'stage_id', 'battle_id'];
        for (var i = 0; i < keys.length; i++) {
            var k = keys[i];
            if (params[k] !== undefined) out[k] = params[k];
        }
        if (Array.isArray(params.source_ids)) out.source_ids = params.source_ids.slice(0, 8);
        if (Array.isArray(params.source_indices)) out.source_indices = params.source_indices.slice(0, 8);
        return out;
    }

    function snapshotBattleContextReadOnly() {
        var out = {};
        try {
            if (G.SceneManager && typeof G.SceneManager.getCurrentSceneName === 'function') {
                out.scene = G.SceneManager.getCurrentSceneName();
            }
        } catch (_) {}
        out.speedmod = {
            speed: state.speed,
            mode1: state.mode1,
            mode2: state.mode2,
            guardActive: isGuardActive(),
            m1Depth: state.mode1SkillSkipDepth,
            cwDepth: state.cardWaitSkipDepth,
        };
        try {
            var uctx = G.GameUser && G.GameUser.uctx;
            var wt = (uctx && typeof uctx.getBattleWorktable === 'function') ? uctx.getBattleWorktable() : null;
            if (wt && wt.battle) {
                var b = wt.battle;
                var ua = Array.isArray(b.user_actions) ? b.user_actions : [];
                var bi = wt.battleInitWorktable && wt.battleInitWorktable.battle_init;
                out.wt = {
                    res_id: b.battle_res_id || (bi && bi.battle_res_id) || null,
                    turn: b.turn,
                    state: b.current_state,
                    game_end: !!b.game_end,
                    game_result: b.game_result,
                    use_card_count: b.use_card_count,
                    energy: b.energy,
                    ep: b.ep,
                    hash: (typeof wt.getBattleHash === 'function') ? wt.getBattleHash() : null,
                    ua_len: ua.length,
                    ua_last3: ua.slice(-3),
                    ab_len: Array.isArray(b.action_blocks) ? b.action_blocks.length : 0,
                    seeds: (uctx.random && typeof uctx.random.getSeeds === 'function') ? uctx.random.getSeeds() : null,
                };
            }
        } catch (_) {}
        try {
            var stage = state.refs && state.refs.BattleStageInst;
            if (stage && !stage.terminated) {
                var lg = stage.logic;
                out.stage = {
                    ui_state: stage.ui_state,
                    exec_err_locked: !!stage.execution_error_locked,
                    fatal_end: !!stage.fatal_end,
                    is_game_end: !!stage.is_game_end,
                    logic_turn: (lg && lg.work_table) ? lg.work_table.turn : null,
                    logic_state: lg ? lg.curr_logic_state : null,
                    during_turnover: lg ? !!lg.during_turnover : null,
                    enemy_turn: lg ? !!lg.enemy_turn : null,
                    turnover_pending: lg ? !!lg.turn_over_result_pending : null,
                    token_pool_len: (lg && Array.isArray(lg.token_pool)) ? lg.token_pool.length : null,
                    logic_ab_len: (lg && lg.work_table && Array.isArray(lg.work_table.action_blocks)) ? lg.work_table.action_blocks.length : null,
                };
            }
        } catch (_) {}
        try {
            var EE = diagRefs.ExecutionExchange;
            if (EE && Array.isArray(EE.pending_server_steps)) {
                out.pending_optimistic = EE.pending_server_steps.map(function (s) {
                    return s ? (String(s.context_name) + '.' + String(s.command_name)) : '';
                });
            }
        } catch (_) {}
        return out;
    }

    function installConsoleDiagHook() {
        if (diagState.consoleHooked || typeof console === 'undefined' || !console) return;
        var formatArgs = function (args) {
            var parts = [];
            for (var i = 0; i < args.length; i++) {
                var a = args[i];
                if (typeof a === 'string') {
                    parts.push(a);
                } else if (a instanceof Error) {
                    parts.push(String(a.message || a) + (a.stack ? (' | ' + String(a.stack).slice(0, 400)) : ''));
                } else {
                    parts.push(safeDiagStringify(a, 500));
                }
            }
            var joined = parts.join(' ');
            return joined.length > 2000 ? (joined.slice(0, 2000) + '...(trunc)') : joined;
        };

        if (typeof console.error === 'function' && !console.error.__smDiagHooked) {
            var origErr = console.error;
            var wrappedErr = function () {
                try {
                    var text = formatArgs(arguments);
                    var sig = text.slice(0, 120);
                    var now = Date.now();
                    if (sig !== diagState.lastConsoleErrSig || (now - diagState.lastConsoleErrAt) >= 2000) {
                        diagState.lastConsoleErrSig = sig;
                        diagState.lastConsoleErrAt = now;
                        var inBattle = !!(state.refs.BattleStageInst && !state.refs.BattleStageInst.terminated);
                        appendDiagLog({
                            kind: 'console_error',
                            text: text,
                            ctx: (inBattle || DIAG_CONSOLE_INFO_RE.test(text)) ? snapshotBattleContextReadOnly() : { scene: (G.SceneManager && G.SceneManager.getCurrentSceneName ? G.SceneManager.getCurrentSceneName() : '') },
                        });
                    }
                } catch (_) {}
                return origErr.apply(this, arguments);
            };
            wrappedErr.__smDiagHooked = true;
            console.error = wrappedErr;
        }

        ['info', 'warn'].forEach(function (lvl) {
            if (typeof console[lvl] === 'function' && !console[lvl].__smDiagHooked) {
                var origFn = console[lvl];
                var wrappedFn = function () {
                    try {
                        var text = formatArgs(arguments);
                        if (DIAG_CONSOLE_INFO_RE.test(text)) {
                            appendDiagLog({
                                kind: 'console_diag',
                                level: lvl,
                                text: text,
                                ctx: snapshotBattleContextReadOnly(),
                            });
                        }
                    } catch (_) {}
                    return origFn.apply(this, arguments);
                };
                wrappedFn.__smDiagHooked = true;
                console[lvl] = wrappedFn;
            }
        });
        diagState.consoleHooked = true;
    }

    function hookBattleDiagModules(netQueryMod, networkMod, battleLogicMod, confirmPopupMod, stageEventMod, battleEventMod, execExchMod) {
        if (execExchMod && execExchMod.ExecutionExchange) {
            diagRefs.ExecutionExchange = execExchMod.ExecutionExchange;
        }
        installConsoleDiagHook();
        var ok = true;

        // 1. NetQueryHandle.prototype.oncomplete (framework/netquery.js:340)
        var NetQueryHandle = netQueryMod && netQueryMod.NetQueryHandle;
        if (NetQueryHandle && NetQueryHandle.prototype && typeof NetQueryHandle.prototype.oncomplete === 'function') {
            if (!NetQueryHandle.prototype.oncomplete.__smDiagHooked) {
                var origOnComplete = NetQueryHandle.prototype.oncomplete;
                var wrappedOnComplete = function (resp, isOk) {
                    try {
                        var cmd = this.cmd;
                        var params = this.params;
                        var subCmd = (params && params.cmd != null) ? String(params.cmd) : '';
                        var isErr = (!isOk) || (resp && resp.res === 'err');
                        var entry = {
                            ts: Date.now(),
                            qid: this.qid,
                            seq: this.seqnum,
                            cmd: cmd,
                            sub: subCmd,
                            ok: !!isOk,
                            res: resp && resp.res,
                            msg: resp && resp.message,
                            hash: params && params.battle_hash,
                        };
                        if (cmd === 'battle' || cmd === 'multi_battle' || (cmd === 'lobby' && subCmd === 'check_time') || isErr) {
                            diagState.recentQueries.push(entry);
                            if (diagState.recentQueries.length > DIAG_RECENT_MAX) {
                                diagState.recentQueries.shift();
                            }
                        }
                        if (isErr) {
                            appendDiagLog({
                                kind: 'net_error',
                                qid: this.qid,
                                seq: this.seqnum,
                                deferrable: !!this.deferrable,
                                cmd: cmd,
                                subCmd: subCmd,
                                isOk: !!isOk,
                                params: summarizeQueryParams(params),
                                resp: resp ? {
                                    res: resp.res,
                                    message: resp.message,
                                    type: resp.type,
                                    cuid: resp.cuid,
                                    timestamp: resp.timestamp,
                                    value: resp.value,
                                } : null,
                                recentQueries: diagState.recentQueries.slice(-15),
                                ctx: snapshotBattleContextReadOnly(),
                            });
                        }
                    } catch (_) {}
                    return origOnComplete.apply(this, arguments);
                };
                wrappedOnComplete.__smDiagHooked = true;
                NetQueryHandle.prototype.oncomplete = wrappedOnComplete;
            }
        } else {
            recordHookMissing('NetQueryHandle', 'oncomplete');
            ok = false;
        }

        // 2. Network.showErrorPopup (framework/network.js:1277)
        var NetworkCls = (networkMod && networkMod.Network) || G.Network;
        if (NetworkCls && typeof NetworkCls.showErrorPopup === 'function') {
            if (!NetworkCls.showErrorPopup.__smDiagHooked) {
                var origShowErrPopup = NetworkCls.showErrorPopup;
                var wrappedShowErrPopup = function (msgKey) {
                    try {
                        var locText = '';
                        try {
                            if (typeof G.TEXT === 'function') locText = String(G.TEXT(msgKey, false));
                        } catch (_) {}
                        appendDiagLog({
                            kind: 'network_error_popup',
                            rawMsg: String(msgKey || ''),
                            localizedMsg: locText.slice(0, 600),
                            stack: captureStackTop(2, 8),
                            recentQueries: diagState.recentQueries.slice(-10),
                            ctx: snapshotBattleContextReadOnly(),
                        });
                    } catch (_) {}
                    return origShowErrPopup.apply(this, arguments);
                };
                wrappedShowErrPopup.__smDiagHooked = true;
                NetworkCls.showErrorPopup = wrappedShowErrPopup;
            }
        } else {
            recordHookMissing('Network', 'showErrorPopup');
            ok = false;
        }

        // 3. BattleLogic.prototype.createRetryPopup (battle_logic.js:2180 — 666-frame watchdog popup)
        var BattleLogicCls = battleLogicMod && battleLogicMod.BattleLogic;
        if (BattleLogicCls && BattleLogicCls.prototype && typeof BattleLogicCls.prototype.createRetryPopup === 'function') {
            if (!BattleLogicCls.prototype.createRetryPopup.__smDiagHooked) {
                var origCreateRetry = BattleLogicCls.prototype.createRetryPopup;
                var wrappedCreateRetry = function (resolve, tok) {
                    try {
                        var abi = tok && tok.action_battle_info;
                        appendDiagLog({
                            kind: 'battle_retry_popup_666',
                            actionType: abi ? abi.type : null,
                            actionState: abi ? abi.curr_state : null,
                            actionInfo: safeDiagStringify(abi, 1000),
                            tokenPoolLen: Array.isArray(this.token_pool) ? this.token_pool.length : null,
                            stack: captureStackTop(2, 8),
                            recentQueries: diagState.recentQueries.slice(-10),
                            ctx: snapshotBattleContextReadOnly(),
                        });
                    } catch (_) {}
                    return origCreateRetry.apply(this, arguments);
                };
                wrappedCreateRetry.__smDiagHooked = true;
                BattleLogicCls.prototype.createRetryPopup = wrappedCreateRetry;
            }
        } else {
            recordHookMissing('BattleLogic', 'createRetryPopup');
            ok = false;
        }

        // 4. ConfirmPopup.show (confirm_popup.js:38 — captures direct error confirm popups outside Network.showErrorPopup)
        var ConfirmPopupCls = confirmPopupMod && confirmPopupMod.ConfirmPopup;
        if (ConfirmPopupCls && typeof ConfirmPopupCls.show === 'function') {
            if (!ConfirmPopupCls.show.__smDiagHooked) {
                var origConfirmShow = ConfirmPopupCls.show;
                var wrappedConfirmShow = function (content) {
                    try {
                        var txt = String(content || '');
                        var inBattle = !!(state.refs.BattleStageInst && !state.refs.BattleStageInst.terminated);
                        if (DIAG_CONFIRM_ERR_RE.test(txt) || (inBattle && txt.length > 0)) {
                            appendDiagLog({
                                kind: 'confirm_popup',
                                content: txt.slice(0, 600),
                                stack: captureStackTop(2, 8),
                                recentQueries: diagState.recentQueries.slice(-8),
                                ctx: snapshotBattleContextReadOnly(),
                            });
                        }
                    } catch (_) {}
                    return origConfirmShow.apply(this, arguments);
                };
                wrappedConfirmShow.__smDiagHooked = true;
                ConfirmPopupCls.show = wrappedConfirmShow;
            }
        } else {
            recordHookMissing('ConfirmPopup', 'show');
            ok = false;
        }

        // 5. Global Event Listeners: ON_EXECUTION_ERROR & ON_BATTLE_SERVER_ERROR
        var sem = (stageEventMod && stageEventMod.StageEventManager) || G.StageEventManager;
        var stTypes = stageEventMod && stageEventMod.STAGE_EVENT_TYPE;
        var bem = battleEventMod && battleEventMod.BattleEventManager;
        var btTypes = battleEventMod && battleEventMod.BATTLE_EVENT_TYPE;
        if (sem && typeof sem.addGlobalEventListener === 'function' && stTypes && stTypes.ON_EXECUTION_ERROR &&
            bem && typeof bem.addGlobalEventListener === 'function' && btTypes && btTypes.ON_BATTLE_SERVER_ERROR) {
            if (!diagState.eventsHooked) {
                sem.addGlobalEventListener(stTypes.ON_EXECUTION_ERROR, function (ev) {
                    try {
                        var d = (ev && ev.detail) || ev || {};
                        appendDiagLog({
                            kind: 'on_execution_error',
                            error_message: d.error_message || '',
                            error_stack: String(d.error_stack || '').slice(0, 1200),
                            params: summarizeQueryParams(d.params),
                            recentQueries: diagState.recentQueries.slice(-10),
                            ctx: snapshotBattleContextReadOnly(),
                        });
                    } catch (_) {}
                }, { priority: 1000 });
                bem.addGlobalEventListener(btTypes.ON_BATTLE_SERVER_ERROR, function () {
                    try {
                        appendDiagLog({
                            kind: 'on_battle_server_error',
                            recentQueries: diagState.recentQueries.slice(-15),
                            ctx: snapshotBattleContextReadOnly(),
                        });
                    } catch (_) {}
                }, { priority: 1000 });
                diagState.eventsHooked = true;
            }
        } else {
            recordHookMissing('EventManagers', 'ON_EXECUTION_ERROR/ON_BATTLE_SERVER_ERROR');
            ok = false;
        }

        if (ok) {
            state.hooks.battleDiag = true;
            G.__CZN_BATTLE_DIAG__ = {
                version: 2,
                getLogPath: getDiagLogPath,
                getRecentQueries: function () { return diagState.recentQueries.slice(); },
                snapshot: snapshotBattleContextReadOnly,
                logCustom: appendDiagLog,
            };
        }
    }

    // -------------------------------------------------------------------------
    // 1.0.885 Per-uctx Reentrant FIFO Worktable Mutex & Preview Serialization
    // Serializes all live BattleWorktable mutators (ExecutionExchange.execute,
    // CardProc.getCardPreview, CardProc.ensureTurnEndPreview, BattleWorktable.enter)
    // and synchronously wakes yielded DeferredCardPreview slices via abortYield()
    // so live wt.battle is never overwritten by a stale preview snapshot.
    // -------------------------------------------------------------------------
    var previewGuardState = {
        healedCount: 0,
        serializedCount: 0,
        abortedYieldCount: 0,
        skippedTurnEndCount: 0,
    };
    var worktableMutexMap = new WeakMap();

    function getWorktableMutex(uctx) {
        if (!uctx || (typeof uctx !== 'object' && typeof uctx !== 'function')) return null;
        var m = worktableMutexMap.get(uctx);
        if (!m) {
            m = {
                owner: null, // null | 'execute' | 'preview' | 'turnEndPreview' | 'enter'
                reentry: 0,
                queue: [],
                activeYieldAbort: null,
            };
            worktableMutexMap.set(uctx, m);
        }
        return m;
    }

    function canReenterWorktableMutex(m, role) {
        if (!m || !m.owner) return false;
        if (m.owner === 'execute') {
            return (role === 'execute' || role === 'enter' || role === 'inlinePreview');
        }
        if (m.owner === 'enter' && role === 'enter') {
            return true;
        }
        return false;
    }

    function acquireWorktableMutex(uctx, role) {
        var m = getWorktableMutex(uctx);
        if (!m) return Promise.resolve(function () {});

        var makeRelease = function () {
            var released = false;
            return function () {
                if (released) return;
                released = true;
                m.reentry = Math.max(0, m.reentry - 1);
                if (m.reentry > 0) return;
                if (m.queue.length > 0) {
                    var next = m.queue.shift();
                    m.owner = next.role;
                    m.reentry = 1;
                    next.resolve(makeRelease());
                } else {
                    m.owner = null;
                }
            };
        };

        if (m.owner === null) {
            m.owner = (role === 'inlinePreview') ? 'preview' : role;
            m.reentry = 1;
            return Promise.resolve(makeRelease());
        }
        if (canReenterWorktableMutex(m, role)) {
            m.reentry++;
            return Promise.resolve(makeRelease());
        }

        previewGuardState.serializedCount++;
        return new Promise(function (resolve) {
            m.queue.push({ role: (role === 'inlinePreview') ? 'preview' : role, resolve: resolve });
        });
    }

    function hookPreviewGuardModules(battleWorktableMod, cardProcMod, deferredPreviewMod, execExchMod) {
        var BattleWorktable = battleWorktableMod && battleWorktableMod.BattleWorktable;
        var CardProc = cardProcMod && cardProcMod.CardProc;
        var DeferredCardPreview = deferredPreviewMod && deferredPreviewMod.DeferredCardPreview;
        var ExecutionExchange = execExchMod && execExchMod.ExecutionExchange;

        function resolveWtFromUctx(uctx) {
            if (!uctx) return null;
            try {
                if (BattleWorktable && typeof uctx.getWorktableIfExists === 'function') {
                    return uctx.getWorktableIfExists(BattleWorktable);
                }
                if (typeof uctx.getBattleWorktable === 'function') {
                    return uctx.getBattleWorktable();
                }
            } catch (_) {}
            return null;
        }

        function healLeakedPreview(wt, where, extra) {
            if (!wt) return false;
            var leakedPreview = (wt.isPreview !== 0 && wt.isPreview != null);
            var leakedTurnEnd = (wt.turnEndHpPreviewing === true);
            if (!leakedPreview && !leakedTurnEnd) return false;
            var prevVal = wt.isPreview;
            var prevTurnEnd = wt.turnEndHpPreviewing;
            wt.isPreview = 0;
            wt.turnEndHpPreviewing = false;
            previewGuardState.healedCount++;
            try {
                var rec = {
                    kind: 'is_preview_leak_healed',
                    where: where,
                    prevIsPreview: prevVal,
                    prevTurnEndHpPreviewing: prevTurnEnd,
                    healedCount: previewGuardState.healedCount,
                    ctx: snapshotBattleContextReadOnly(),
                };
                if (extra) rec.extra = extra;
                appendDiagLog(rec);
            } catch (_) {}
            return true;
        }

        var ok = true;

        // 1. BattleWorktable.prototype.enter (gamecore/contents/battle_worktable.js:4289)
        if (BattleWorktable && BattleWorktable.prototype && typeof BattleWorktable.prototype.enter === 'function') {
            if (!BattleWorktable.prototype.enter.__smPreviewGuardHooked) {
                var origEnter = BattleWorktable.prototype.enter;
                var wrappedEnter = async function () {
                    var uctx = this && this.uctx;
                    var m = getWorktableMutex(uctx);
                    var release = await acquireWorktableMutex(uctx, 'enter');
                    var isOuterEnter = !!(m && m.owner === 'enter' && m.reentry === 1);
                    try {
                        if (isOuterEnter) {
                            healLeakedPreview(this, 'BattleWorktable.enter.before');
                        }
                        return await origEnter.apply(this, arguments);
                    } finally {
                        if (isOuterEnter) {
                            healLeakedPreview(this, 'BattleWorktable.enter.after');
                        }
                        release();
                    }
                };
                wrappedEnter.__smPreviewGuardHooked = true;
                BattleWorktable.prototype.enter = wrappedEnter;
            }
        } else {
            recordHookMissing('BattleWorktable', 'enter');
            ok = false;
        }

        // 2. CardProc.getCardPreview (gamecore/battle/card_proc.js:566)
        //    Sliced background previews (opts.slicer) never re-enter 'execute' and expose abortYield()
        //    so DeferredCardPreview.beginCommand wakes yielded frames in <0.1ms.
        //    Inline previews without slicer (battle_auto_proc / battle_handler_utils) re-enter 'execute'.
        if (CardProc && typeof CardProc.getCardPreview === 'function') {
            if (!CardProc.getCardPreview.__smPreviewGuardHooked) {
                var origGetCardPreview = CardProc.getCardPreview;
                var wrappedGetCardPreview = async function (uctx, opts) {
                    var isSliced = !!(opts && opts.slicer && typeof opts.slicer.yieldFrame === 'function');
                    var m = getWorktableMutex(uctx);
                    var release = await acquireWorktableMutex(uctx, isSliced ? 'preview' : 'inlinePreview');
                    var isOuterPreview = !!(m && m.owner === 'preview' && m.reentry === 1);
                    var wt = resolveWtFromUctx(uctx);
                    var callArgs = arguments;
                    if (isSliced && m) {
                        var origYieldFrame = opts.slicer.yieldFrame;
                        var wrappedSlicer = Object.assign({}, opts.slicer, {
                            yieldFrame: function () {
                                var abortResolve = null;
                                var abortPromise = new Promise(function (r) { abortResolve = r; });
                                var abortFn = function () {
                                    if (abortResolve) {
                                        var fn = abortResolve;
                                        abortResolve = null;
                                        previewGuardState.abortedYieldCount++;
                                        fn(false);
                                    }
                                };
                                m.activeYieldAbort = abortFn;
                                var origP = Promise.resolve().then(function () {
                                    return origYieldFrame.call(opts.slicer);
                                });
                                return Promise.race([origP, abortPromise]).then(function (val) {
                                    if (m.activeYieldAbort === abortFn) m.activeYieldAbort = null;
                                    return val;
                                }, function (err) {
                                    if (m.activeYieldAbort === abortFn) m.activeYieldAbort = null;
                                    throw err;
                                });
                            }
                        });
                        var nextOpts = Object.assign({}, opts, { slicer: wrappedSlicer });
                        callArgs = Array.prototype.slice.call(arguments);
                        callArgs[1] = nextOpts;
                    }
                    try {
                        if (isOuterPreview) {
                            healLeakedPreview(wt, 'CardProc.getCardPreview.entry');
                        }
                        return await origGetCardPreview.apply(this, callArgs);
                    } finally {
                        if (m) m.activeYieldAbort = null;
                        if (isOuterPreview) {
                            healLeakedPreview(wt || resolveWtFromUctx(uctx), 'CardProc.getCardPreview.exit');
                        }
                        release();
                    }
                };
                wrappedGetCardPreview.__smPreviewGuardHooked = true;
                CardProc.getCardPreview = wrappedGetCardPreview;
            }
        } else {
            recordHookMissing('CardProc', 'getCardPreview');
            ok = false;
        }

        // 3. CardProc.ensureTurnEndPreview (gamecore/battle/card_proc.js:1051)
        //    CRITICAL: await CardProc.previewSettled() BEFORE acquiring the mutex so we never
        //    deadlock if DeferredCardPreview.#run is parked at #waitTick() before getCardPreview!
        if (CardProc && typeof CardProc.ensureTurnEndPreview === 'function') {
            if (!CardProc.ensureTurnEndPreview.__smPreviewGuardHooked) {
                var origEnsureTurnEndPreview = CardProc.ensureTurnEndPreview;
                var wrappedEnsureTurnEndPreview = async function (uctx) {
                    var m = getWorktableMutex(uctx);
                    if (m && m.owner === 'execute') {
                        previewGuardState.skippedTurnEndCount++;
                        return undefined;
                    }
                    var autoSys = state.refs.AutoSystem || G.AutoSystem;
                    if ((autoSys && autoSys.during_auto) || state.aiBattle) {
                        previewGuardState.skippedTurnEndCount++;
                        return undefined;
                    }
                    if (typeof CardProc.previewSettled === 'function') {
                        try { await CardProc.previewSettled(); } catch (_) {}
                    }
                    if (m && m.owner === 'execute') {
                        previewGuardState.skippedTurnEndCount++;
                        return undefined;
                    }
                    var release = await acquireWorktableMutex(uctx, 'turnEndPreview');
                    var wt = resolveWtFromUctx(uctx);
                    try {
                        return await origEnsureTurnEndPreview.apply(this, arguments);
                    } finally {
                        healLeakedPreview(wt || resolveWtFromUctx(uctx), 'CardProc.ensureTurnEndPreview.exit');
                        release();
                    }
                };
                wrappedEnsureTurnEndPreview.__smPreviewGuardHooked = true;
                CardProc.ensureTurnEndPreview = wrappedEnsureTurnEndPreview;
            }
        } else {
            recordHookMissing('CardProc', 'ensureTurnEndPreview');
            ok = false;
        }

        // 4. ExecutionExchange.prototype.execute (gamecore/foundation/execution_exchange.js:115)
        //    Cancels/aborts any active sliced preview via beginCommand -> abortYield(), then strictly
        //    acquires the per-uctx FIFO mutex (NEVER falls through lockless while a preview mutates wt.battle!).
        if (ExecutionExchange && ExecutionExchange.prototype && typeof ExecutionExchange.prototype.execute === 'function') {
            if (!ExecutionExchange.prototype.execute.__smPreviewGuardHooked) {
                var origExecute = ExecutionExchange.prototype.execute;
                var wrappedExecute = async function (ctxName, params) {
                    var uctx = this && this.uctx;
                    var m = getWorktableMutex(uctx);
                    var dcpLocked = false;
                    if (DeferredCardPreview && typeof DeferredCardPreview.beginCommand === 'function') {
                        try {
                            DeferredCardPreview.beginCommand(uctx);
                            dcpLocked = true;
                        } catch (_) {}
                    }
                    if (m && typeof m.activeYieldAbort === 'function') {
                        try { m.activeYieldAbort(); } catch (_) {}
                    }
                    var release = await acquireWorktableMutex(uctx, 'execute');
                    var isOuterExec = !!(m && m.owner === 'execute' && m.reentry === 1);
                    try {
                        if (isOuterExec) {
                            healLeakedPreview(
                                resolveWtFromUctx(uctx),
                                'ExecutionExchange.execute',
                                { ctxName: ctxName, cmd: params && params.cmd }
                            );
                        }
                        return await origExecute.apply(this, arguments);
                    } finally {
                        release();
                        if (dcpLocked && DeferredCardPreview && typeof DeferredCardPreview.endCommand === 'function') {
                            try { DeferredCardPreview.endCommand(uctx); } catch (_) {}
                        }
                    }
                };
                wrappedExecute.__smPreviewGuardHooked = true;
                ExecutionExchange.prototype.execute = wrappedExecute;
            }
        } else {
            recordHookMissing('ExecutionExchange', 'execute');
            ok = false;
        }

        // 5. Optional DeferredCardPreview.beginCommand (1.0.885+, game/ingame/battle/deferred_card_preview.js:279)
        //    Synchronously wakes any yielded preview slice; NEVER calls healLeakedPreview while mutex is held!
        if (DeferredCardPreview && typeof DeferredCardPreview.beginCommand === 'function') {
            if (!DeferredCardPreview.beginCommand.__smPreviewGuardHooked) {
                var origBeginCommand = DeferredCardPreview.beginCommand;
                var wrappedBeginCommand = function (uctx) {
                    var res = origBeginCommand.apply(this, arguments);
                    var m = getWorktableMutex(uctx);
                    if (m && typeof m.activeYieldAbort === 'function') {
                        try { m.activeYieldAbort(); } catch (_) {}
                    }
                    if (!m || m.owner === null) {
                        healLeakedPreview(resolveWtFromUctx(uctx), 'DeferredCardPreview.beginCommand');
                    }
                    return res;
                };
                wrappedBeginCommand.__smPreviewGuardHooked = true;
                DeferredCardPreview.beginCommand = wrappedBeginCommand;
            }
        }

        if (ok) {
            state.hooks.previewGuard = true;
            if (G.__CZN_BATTLE_DIAG__) {
                G.__CZN_BATTLE_DIAG__.previewGuard = previewGuardState;
            }
        }
    }

    async function installAllMainModuleHooks(ML) {
        if (!ML || typeof ML.loadModule !== 'function') return;
        installCocosActionHooks();
        installCocosLabelT2SHooks();

        try {
            var moduleSpecs = [
                'framework/boost.ts',                       // 0
                'framework/scheduler_manager.ts',           // 1 (split from framework/scheduler.ts)
                'framework/framework.ts',                   // 2
                'framework/action_manager.ts',              // 3
                'framework/action_objects.ts',              // 4
                'game/draw_fx.ts',                          // 5
                'platform/uiloader.ts',                     // 6
                'framework/effect.ts',                      // 7
                'game/ingame/battle/battle_stage.ts',       // 8
                'game_ui/battle_stage_ui.ts',               // 9
                'game/ingame/battle/battle_unit_layout.ts', // 10
                'game_ui/ingame/deck/battle_deck_ui.ts',    // 11
                'game/ingame/entity/entity_enemy.ts',       // 12
                'game/ingame/entity/entity_manager.ts',     // 13
                'framework/animation_node.ts',              // 14
                'framework/aninode_component_united.ts',    // 15
                'framework/aninode_component_event.ts',     // 16
                'framework/aninode_component_shader.ts',    // 17
                'data/resdb.ts',                            // 18
                'framework/textdict.ts',                    // 19
                'game/mail_util.ts',                        // 20
                'game_ui/toast/notice_rolling_toast.ts',    // 21
                'game/tooltip.ts',                          // 22
                'framework/auto_system.ts',                 // 23
                'framework/netquery.ts',                    // 24
                'framework/network.ts',                     // 25
                'game/ingame/battle/battle_logic.ts',       // 26
                'game_ui/common/confirm_popup.ts',          // 27
                'game/event_manager/stage_event.ts',        // 28
                'game/event_manager/battle_event.ts',       // 29
                'gamecore/foundation/execution_exchange.ts',// 30
                'gamecore/contents/battle_worktable.ts',    // 31
                'gamecore/battle/card_proc.ts',             // 32
                'game/ingame/battle/deferred_card_preview.ts', // 33
                'game_ui/game_card_select_ui.ts',           // 34
                'game_ui/game_card_select_ui_r_spark.ts',   // 35
                'game_ui/popup_base.ts',                    // 36
                'game/multiplay/multiplay_lobby.ts',        // 37
                'game/ingame/game_object_provider.ts',      // 38
                'game_ui/game_card_select_ui_base.ts',      // 39
                'game/multiplay_define.ts',                 // 40
                'game/ingame/movie_transition.ts',          // 41
                'game/event_manager/ingame_notice_event.ts',// 42
                'framework/event_manager.ts',               // 43
            ];
            var results = await Promise.all(moduleSpecs.map(function (p) {
                return loadGameModule(ML, p);
            }));
            if (!results[1]) {
                results[1] = await loadGameModule(ML, 'framework/scheduler.ts');
            }
            for (var mIdx = 0; mIdx < 18; mIdx++) {
                if (!results[mIdx]) {
                    recordHookMissing(moduleSpecs[mIdx], 'loadModule');
                }
            }

            if (results[38] && results[38].GameObjectProvider) {
                state.refs.GameObjectProvider = results[38].GameObjectProvider;
            }
            if (results[41] && results[41].MovieTransition) {
                state.refs.MovieTransition = results[41].MovieTransition;
            }
            if (results[42]) {
                state.refs.IngameNoticeEventMod = results[42];
            }
            if (results[43]) {
                state.refs.EventManagerMod = results[43];
            }

            hookPopupGuardModules(results[36], results[39]);
            hookBoostModule(results[0]);
            hookSchedulerModule(results[1]);
            hookFrameworkModule(results[2]);
            hookActionManagerModule(results[3]);
            hookActionObjectsModule(results[4]);
            hookDrawFxModule(results[5]);
            hookUILoaderModule(results[6]);
            hookEffectModule(results[7]);
            hookBattleStageModule(results[8]);
            hookBattleStageUIModule(results[9]);
            hookBattleUnitLayoutModule(results[10]);
            hookBattleDeckUIModule(results[11]);
            hookBattleLogicModule(results[26]);
            hookEntityEnemyModule(results[12]);
            hookEntityManagerModule(results[13]);
            hookUnitedAndAnimationNode(results[14], results[15]);
            hookEventComponentModule(results[16]);
            hookShaderComponentModule(results[17]);
            hookLocalizationExtraModules(results[18], results[19], results[20], results[21], results[22]);
            if (results[23] && results[23].AutoSystem) {
                state.refs.AutoSystem = results[23].AutoSystem;
            }
            hookBattleDiagModules(results[24], results[25], results[26], results[27], results[28], results[29], results[30]);
            hookPreviewGuardModules(results[31], results[32], results[33], results[30]);
            hookGameCardSelectUIModule(results[34]);
            hookGameCardSelectUIRSparkModule(results[35]);
            hookMultiplayLobbyModule(results[37], results[40]);

            state.mainLoaded = true;
            applyTimeScaleNow();
            refreshUI();
        } catch (err) {
            try { console.error('[SpeedMod] Hook install error:', err); } catch (_) {}
        }
    }

    // Intercept globalThis.ModuleLoader assignment from core/module_loader.js
    function setupModuleLoaderTrap() {
        var _internalML = G.ModuleLoader;

        function patchML(ML) {
            if (!ML || ML.__smPatched) return;
            ML.__smPatched = true;
            if (typeof ML.loadModules === 'function') {
                var origLoadModules = ML.loadModules;
                ML.loadModules = async function () {
                    var res = await origLoadModules.apply(this, arguments);
                    await installAllMainModuleHooks(ML);
                    return res;
                };
            }
        }

        if (_internalML) {
            patchML(_internalML);
        } else {
            try {
                Object.defineProperty(G, 'ModuleLoader', {
                    configurable: true,
                    enumerable: true,
                    get: function () { return _internalML; },
                    set: function (val) {
                        _internalML = val;
                        patchML(val);
                    }
                });
            } catch (_) {}
        }
    }

    // -------------------------------------------------------------------------
    // Floating Touch / Mouse Overlay UI + PC Hotkeys (F7..F12)
    // -------------------------------------------------------------------------
    var UI_CDN_SHIFT = 54;
    var UI_AI_SHIFT = 0;
    var UI_BOTTOM_SHIFT = UI_CDN_SHIFT + UI_AI_SHIFT;

    var uiNodes = {
        root: null,
        pillBg: null,
        pillLabel: null,
        panel: null,
        sliderLabel: null,
        sliderThumb: null,
        presetBgs: [],
        m1Bg: null,
        m1Label: null,
        m2Bg: null,
        m2Label: null,
        t2sBg: null,
        t2sLabel: null,
        cdnBypassBg: null,
        cdnBypassLabel: null,
        skipCdnBg: null,
        skipCdnLabel: null,
        kbListener: null,
        afterUpdateListener: null,
    };

    var PILL_W = 186;
    var PILL_H = 56;
    var PANEL_W = 476;
    var PANEL_H = 228 + UI_BOTTOM_SHIFT;
    var SLIDER_X = 68;
    var SLIDER_LEN = 296;

    function makeColor(r, g, b, a) {
        return new cc.Color(r, g, b, a === undefined ? 255 : a);
    }

    function createLabelNode(text, fontSize) {
        var lbl = null;
        try {
            if (cc.Label && typeof cc.Label.createWithTTF === 'function') {
                lbl = cc.Label.createWithTTF(text, 'font/font_main.ttf', fontSize);
            }
        } catch (_) {}
        if (!lbl) {
            try {
                if (cc.Label && typeof cc.Label.createWithSystemFont === 'function') {
                    lbl = cc.Label.createWithSystemFont(text, 'Arial', fontSize);
                } else if (cc.Label && typeof cc.Label.create === 'function') {
                    lbl = cc.Label.create(text, 'Arial', fontSize);
                }
            } catch (_) {}
        }
        if (lbl) lbl.__smIgnoreT2S = true;
        return lbl;
    }

    function createTouchBox(w, h, color, onTap) {
        var box;
        if (typeof ccui !== 'undefined' && ccui.Widget && typeof ccui.Widget.create === 'function') {
            box = ccui.Widget.create();
            try { box.setAnchorPoint(0, 0); } catch (_) {}
            box.setTouchEnabled(true);
            var bg = cc.LayerColor.create(color);
            setSize(bg, w, h);
            box.addChild(bg, 0);
            box._bgLayer = bg;
            if (typeof onTap === 'function') {
                box.addTouchEventListener(function (sender, evType) {
                    // evType === 2 is TOUCH_EVENT_ENDED in Cocos UI Widget
                    if (evType === 2) {
                        onTap();
                    }
                });
            }
        } else {
            box = cc.LayerColor.create(color);
            box._bgLayer = box;
        }
        setSize(box, w, h);
        return box;
    }

    function setBoxColor(box, r, g, b) {
        var target = (box && box._bgLayer) ? box._bgLayer : box;
        if (!target || !isValidObj(target)) return;
        try { target.setColor(makeColor(r, g, b)); } catch (_) {}
    }

    function repositionPanel() {
        if (!uiNodes.root || !uiNodes.panel || !isValidObj(uiNodes.panel)) return;
        var ws = getWinSize();
        var pos = getPos(uiNodes.root);
        var px = 0;
        if (pos.x + PANEL_W > ws.width - 12) {
            px = (ws.width - 12) - pos.x - PANEL_W;
        }
        if (pos.x + px < 12) {
            px = 12 - pos.x;
        }
        var py = (pos.y - PANEL_H - 10 >= 12) ? (-PANEL_H - 10) : (PILL_H + 10);
        setPos(uiNodes.panel, px, py);
    }

    function refreshUI() {
        if (!uiNodes.root || !isValidObj(uiNodes.root)) return;
        try {
            uiNodes.root.setVisible(!!state.uiVisible);
            if (uiNodes.panel && isValidObj(uiNodes.panel)) {
                uiNodes.panel.setVisible(!!(state.uiVisible && state.panelOpen));
                if (state.panelOpen) repositionPanel();
            }

            var liveGuard = isGuardActive();
            state.guardActive = liveGuard;
            if (uiNodes.pillLabel && isValidObj(uiNodes.pillLabel)) {
                var spdTxt = (state.speed % 1 === 0) ? (state.speed + 'x') : (state.speed.toFixed(1) + 'x');
                var tags = [];
                if (state.mode1) tags.push('M1');
                if (state.mode2) tags.push('M2');
                if (state.t2s) tags.push('简');
                if (liveGuard) tags.push('1x保');
                var fullTxt = tags.length > 0 ? (spdTxt + '·' + tags.join('+')) : spdTxt;
                uiNodes.pillLabel.setString(fullTxt);

                if (liveGuard) {
                    uiNodes.pillLabel.setColor(makeColor(255, 215, 70));
                    setBoxColor(uiNodes.pillBg, 65, 52, 18);
                } else if (state.mode1) {
                    uiNodes.pillLabel.setColor(makeColor(255, 110, 110));
                    setBoxColor(uiNodes.pillBg, 58, 22, 26);
                } else if (state.mode2 || state.speed > 1.0) {
                    uiNodes.pillLabel.setColor(makeColor(90, 255, 165));
                    setBoxColor(uiNodes.pillBg, 20, 48, 38);
                } else {
                    uiNodes.pillLabel.setColor(makeColor(220, 225, 235));
                    setBoxColor(uiNodes.pillBg, 24, 28, 38);
                }
            }

            if (uiNodes.sliderLabel && isValidObj(uiNodes.sliderLabel)) {
                uiNodes.sliderLabel.setString('全局倍速: ' + state.speed.toFixed(1) + 'x  (F9切换 / F10重置)');
            }
            if (uiNodes.sliderThumb && isValidObj(uiNodes.sliderThumb)) {
                var pct = Math.max(0, Math.min(1, (state.speed - 1.0) / 9.0));
                setPos(uiNodes.sliderThumb, SLIDER_X + pct * SLIDER_LEN - 12, 146 + UI_BOTTOM_SHIFT);
            }

            for (var i = 0; i < uiNodes.presetBgs.length; i++) {
                var item = uiNodes.presetBgs[i];
                if (item && isValidObj(item.box)) {
                    var active = Math.abs(state.speed - item.val) < 0.05;
                    setBoxColor(item.box, active ? 46 : 42, active ? 135 : 46, active ? 98 : 58);
                }
            }

            if (uiNodes.m1Bg && isValidObj(uiNodes.m1Bg)) {
                setBoxColor(uiNodes.m1Bg, state.mode1 ? 175 : 45, state.mode1 ? 52 : 48, state.mode1 ? 58 : 60);
            }
            if (uiNodes.m1Label && isValidObj(uiNodes.m1Label)) {
                uiNodes.m1Label.setString('跳动画: ' + (state.mode1 ? 'ON' : 'OFF'));
            }

            if (uiNodes.m2Bg && isValidObj(uiNodes.m2Bg)) {
                setBoxColor(uiNodes.m2Bg, state.mode2 ? 42 : 45, state.mode2 ? 132 : 48, state.mode2 ? 168 : 60);
            }
            if (uiNodes.m2Label && isValidObj(uiNodes.m2Label)) {
                uiNodes.m2Label.setString('丝滑牌: ' + (state.mode2 ? 'ON' : 'OFF'));
            }

            if (uiNodes.t2sBg && isValidObj(uiNodes.t2sBg)) {
                setBoxColor(uiNodes.t2sBg, state.t2s ? 46 : 45, state.t2s ? 142 : 48, state.t2s ? 96 : 60);
            }
            if (uiNodes.t2sLabel && isValidObj(uiNodes.t2sLabel)) {
                uiNodes.t2sLabel.setString('繁转简: ' + (state.t2s ? 'ON' : 'OFF'));
            }

            var isBypassedBySkip = !!(state.cdnBypassActive && state.cdnBypassReason.indexOf('skipCdnCheck') === 0);
            var isBypassedByCdnError = !!(state.cdnBypassActive && !isBypassedBySkip);
            if (uiNodes.cdnBypassBg && isValidObj(uiNodes.cdnBypassBg)) {
                if (state.cdnBypass && isBypassedByCdnError) {
                    setBoxColor(uiNodes.cdnBypassBg, 36, 148, 128);
                } else if (state.cdnBypass) {
                    setBoxColor(uiNodes.cdnBypassBg, 42, 122, 92);
                } else {
                    setBoxColor(uiNodes.cdnBypassBg, 45, 48, 60);
                }
            }
            if (uiNodes.cdnBypassLabel && isValidObj(uiNodes.cdnBypassLabel)) {
                uiNodes.cdnBypassLabel.setString('CDN403放行: ' + (state.cdnBypass ? (isBypassedByCdnError ? '已放行' : 'ON') : 'OFF'));
            }

            if (uiNodes.skipCdnBg && isValidObj(uiNodes.skipCdnBg)) {
                if (state.skipCdnCheck && isBypassedBySkip) {
                    setBoxColor(uiNodes.skipCdnBg, 192, 126, 32);
                } else if (state.skipCdnCheck) {
                    setBoxColor(uiNodes.skipCdnBg, 168, 108, 28);
                } else {
                    setBoxColor(uiNodes.skipCdnBg, 45, 48, 60);
                }
            }
            if (uiNodes.skipCdnLabel && isValidObj(uiNodes.skipCdnLabel)) {
                uiNodes.skipCdnLabel.setString('跳过CDN检查: ' + (state.skipCdnCheck ? (isBypassedBySkip ? '已跳过' : 'ON(不发)') : 'OFF'));
            }

        } catch (_) {}
    }

    function buildFloatingUI() {
        var ws = getWinSize();
        if (state.posX < 0 || state.posY < 0) {
            state.posX = 36;
            state.posY = Math.max(120, ws.height - 96);
        } else {
            state.posX = Math.max(8, Math.min(ws.width - PILL_W - 8, state.posX));
            state.posY = Math.max(8, Math.min(ws.height - PILL_H - 8, state.posY));
        }

        var root = cc.Node.create();
        setPos(root, state.posX, state.posY);
        uiNodes.root = root;

        // 1. Draggable Pill Button
        var pill = createTouchBox(PILL_W, PILL_H, makeColor(24, 28, 38, 220), null);
        root.addChild(pill, 2);
        uiNodes.pillBg = pill;

        var pillBorderTop = cc.LayerColor.create(makeColor(90, 200, 255, 160));
        setSize(pillBorderTop, PILL_W, 2);
        setPos(pillBorderTop, 0, PILL_H - 2);
        pill.addChild(pillBorderTop, 1);

        var pillLbl = createLabelNode('1x·简', 22);
        if (pillLbl) {
            setPos(pillLbl, PILL_W / 2, PILL_H / 2);
            pill.addChild(pillLbl, 2);
            uiNodes.pillLabel = pillLbl;
        }

        // Drag + tap handler on pill widget
        var dragStart = null;
        var dragOrig = null;
        var moved = false;

        function extractTouchPos(sender, evType, x, y) {
            if (typeof x === 'number' && typeof y === 'number') return { x: x, y: y };
            var p = null;
            try {
                if (evType === 0 && sender.getTouchBeganPosition) p = sender.getTouchBeganPosition();
                else if (evType === 1 && sender.getTouchMovePosition) p = sender.getTouchMovePosition();
                else if (sender.getTouchEndPosition) p = sender.getTouchEndPosition();
            } catch (_) {}
            if (Array.isArray(p)) return { x: p[0] || 0, y: p[1] || 0 };
            if (p && typeof p.x === 'number') return { x: p.x, y: p.y };
            return { x: 0, y: 0 };
        }

        if (typeof pill.addTouchEventListener === 'function') {
            pill.addTouchEventListener(function (sender, evType, x, y) {
                var pt = extractTouchPos(sender, evType, x, y);
                if (evType === 0) {
                    dragStart = pt;
                    dragOrig = getPos(root);
                    moved = false;
                } else if (evType === 1 && dragStart && dragOrig) {
                    var dx = pt.x - dragStart.x;
                    var dy = pt.y - dragStart.y;
                    if (!moved && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) moved = true;
                    if (moved) {
                        var curWs = getWinSize();
                        var nx = Math.max(4, Math.min(curWs.width - PILL_W - 4, dragOrig.x + dx));
                        var ny = Math.max(4, Math.min(curWs.height - PILL_H - 4, dragOrig.y + dy));
                        state.posX = nx;
                        state.posY = ny;
                        setPos(root, nx, ny);
                        if (state.panelOpen) repositionPanel();
                    }
                } else if (evType === 2 || evType === 3) {
                    if (moved) {
                        saveConfig();
                    } else if (evType === 2) {
                        state.panelOpen = !state.panelOpen;
                        refreshUI();
                    }
                    dragStart = null;
                }
            });
        }

        // 2. Expanded Touch Control Panel
        var panel = createTouchBox(PANEL_W, PANEL_H, makeColor(18, 22, 30, 242), function () {});
        panel.setVisible(false);
        root.addChild(panel, 5);
        uiNodes.panel = panel;

        var panelHeaderLine = cc.LayerColor.create(makeColor(70, 160, 240, 180));
        setSize(panelHeaderLine, PANEL_W, 2);
        setPos(panelHeaderLine, 0, PANEL_H - 2);
        panel.addChild(panelHeaderLine, 1);

        // Slider Title
        var sLbl = createLabelNode('全局倍速: 1.0x', 20);
        if (sLbl) {
            setPos(sLbl, PANEL_W / 2, 198 + UI_BOTTOM_SHIFT);
            panel.addChild(sLbl, 2);
            uiNodes.sliderLabel = sLbl;
        }

        // [-] button, Slider Track + Thumb, [+] button
        var minusBtn = createTouchBox(44, 38, makeColor(44, 50, 64, 255), function () {
            setUserSpeed(state.speed - 0.5);
        });
        setPos(minusBtn, 14, 140 + UI_BOTTOM_SHIFT);
        var minusTxt = createLabelNode('-', 28);
        if (minusTxt) { setPos(minusTxt, 22, 19); minusBtn.addChild(minusTxt, 2); }
        panel.addChild(minusBtn, 2);

        var plusBtn = createTouchBox(44, 38, makeColor(44, 50, 64, 255), function () {
            setUserSpeed(state.speed + 0.5);
        });
        setPos(plusBtn, PANEL_W - 58, 140 + UI_BOTTOM_SHIFT);
        var plusTxt = createLabelNode('+', 26);
        if (plusTxt) { setPos(plusTxt, 22, 19); plusBtn.addChild(plusTxt, 2); }
        panel.addChild(plusBtn, 2);

        var sliderHit = createTouchBox(SLIDER_LEN + 24, 42, makeColor(28, 34, 46, 255), null);
        setPos(sliderHit, SLIDER_X - 12, 138 + UI_BOTTOM_SHIFT);
        panel.addChild(sliderHit, 2);

        var track = cc.LayerColor.create(makeColor(95, 110, 135, 255));
        setSize(track, SLIDER_LEN, 8);
        setPos(track, SLIDER_X, 155 + UI_BOTTOM_SHIFT);
        panel.addChild(track, 3);

        var thumb = cc.LayerColor.create(makeColor(110, 235, 180, 255));
        setSize(thumb, 24, 28);
        setPos(thumb, SLIDER_X - 12, 146 + UI_BOTTOM_SHIFT);
        panel.addChild(thumb, 4);
        uiNodes.sliderThumb = thumb;

        if (typeof sliderHit.addTouchEventListener === 'function') {
            var updateFromSliderTouch = function (sender, evType, x, y) {
                var pt = extractTouchPos(sender, evType, x, y);
                var rPos = getPos(root);
                var pPos = getPos(panel);
                var localX = pt.x - (rPos.x + pPos.x);
                var pct = Math.max(0, Math.min(1, (localX - SLIDER_X) / SLIDER_LEN));
                var spd = 1.0 + pct * 9.0;
                setUserSpeed(spd);
            };
            sliderHit.addTouchEventListener(function (sender, evType, x, y) {
                if (evType === 0 || evType === 1 || evType === 2) {
                    updateFromSliderTouch(sender, evType, x, y);
                }
            });
        }

        // Preset Row: [1x] [2x] [3x] [5x] [8x]
        uiNodes.presetBgs = [];
        var pw = 80;
        var gap = 11;
        var startX = 16;
        for (var i = 0; i < PANEL_PRESETS.length; i++) {
            (function (val, idx) {
                var pBox = createTouchBox(pw, 40, makeColor(42, 46, 58, 255), function () {
                    setUserSpeed(val);
                });
                setPos(pBox, startX + idx * (pw + gap), 84 + UI_BOTTOM_SHIFT);
                var pTxt = createLabelNode(val + 'x', 21);
                if (pTxt) {
                    setPos(pTxt, pw / 2, 20);
                    pBox.addChild(pTxt, 2);
                }
                panel.addChild(pBox, 2);
                uiNodes.presetBgs.push({ val: val, box: pBox });
            })(PANEL_PRESETS[i], i);
        }

        // Mode Row: [跳动画(F11)] [丝滑牌(F8)] [繁转简(F7)]
        var m1Box = createTouchBox(140, 48, makeColor(45, 48, 60, 255), function () {
            toggleMode1();
        });
        setPos(m1Box, 16, 18 + UI_BOTTOM_SHIFT);
        var m1Txt = createLabelNode('跳动画: OFF', 19);
        if (m1Txt) {
            setPos(m1Txt, 70, 24);
            m1Box.addChild(m1Txt, 2);
            uiNodes.m1Label = m1Txt;
        }
        panel.addChild(m1Box, 2);
        uiNodes.m1Bg = m1Box;

        var m2Box = createTouchBox(140, 48, makeColor(45, 48, 60, 255), function () {
            toggleMode2();
        });
        setPos(m2Box, 168, 18 + UI_BOTTOM_SHIFT);
        var m2Txt = createLabelNode('丝滑牌: OFF', 19);
        if (m2Txt) {
            setPos(m2Txt, 70, 24);
            m2Box.addChild(m2Txt, 2);
            uiNodes.m2Label = m2Txt;
        }
        panel.addChild(m2Box, 2);
        uiNodes.m2Bg = m2Box;

        var t2sBox = createTouchBox(140, 48, makeColor(46, 142, 96, 255), function () {
            toggleT2S();
        });
        setPos(t2sBox, 320, 18 + UI_BOTTOM_SHIFT);
        var t2sTxt = createLabelNode('繁转简: ON', 19);
        if (t2sTxt) {
            setPos(t2sTxt, 70, 24);
            t2sBox.addChild(t2sTxt, 2);
            uiNodes.t2sLabel = t2sTxt;
        }
        panel.addChild(t2sBox, 2);
        uiNodes.t2sBg = t2sBox;

        // Bottom CDN Patch Recovery Row: [CDN403放行: ON] [跳过CDN检查: OFF]
        var cdnBypassBox = createTouchBox(216, 42, makeColor(42, 122, 92, 255), function () {
            toggleCdnBypass();
        });
        setPos(cdnBypassBox, 16, 16);
        var cdnBypassTxt = createLabelNode('CDN403放行: ON', 17);
        if (cdnBypassTxt) {
            setPos(cdnBypassTxt, 108, 21);
            cdnBypassBox.addChild(cdnBypassTxt, 2);
            uiNodes.cdnBypassLabel = cdnBypassTxt;
        }
        panel.addChild(cdnBypassBox, 2);
        uiNodes.cdnBypassBg = cdnBypassBox;

        var skipCdnBox = createTouchBox(216, 42, makeColor(45, 48, 60, 255), function () {
            toggleSkipCdnCheck();
        });
        setPos(skipCdnBox, 244, 16);
        var skipCdnTxt = createLabelNode('跳过CDN检查: OFF', 17);
        if (skipCdnTxt) {
            setPos(skipCdnTxt, 108, 21);
            skipCdnBox.addChild(skipCdnTxt, 2);
            uiNodes.skipCdnLabel = skipCdnTxt;
        }
        panel.addChild(skipCdnBox, 2);
        uiNodes.skipCdnBg = skipCdnBox;


        repositionPanel();
        refreshUI();
        return root;
    }

    function ensureOverlayAttached() {
        if (!cc || !cc.Director) return;
        try {
            var scene = cc.Director.getInstance().getRunningScene();
            if (!scene || !isValidObj(scene)) return;

            if (uiNodes.root && isValidObj(uiNodes.root)) {
                var parent = uiNodes.root.getParent();
                if (parent && isValidObj(parent)) {
                    if (typeof G._get_cocos_refid === 'function') {
                        if (G._get_cocos_refid(parent) === G._get_cocos_refid(scene)) return;
                    } else if (parent === scene) {
                        return;
                    }
                }
                try { uiNodes.root.ejectFromParent(); } catch (_) {
                    try { uiNodes.root.removeFromParent(true); } catch (__e) {}
                }
            }

            uiNodes.root = null;
            var created = buildFloatingUI();
            if (created) {
                scene.addChild(created, 999999);
                refreshUI();
            }
        } catch (_) {}
    }

    function installInputAndTickListeners() {
        if (!cc || !cc.Director) return;
        try {
            var disp = cc.Director.getInstance().getEventDispatcher();
            if (!disp) return;

            // 1) Per-frame scene keep-alive + timescale & Spark guard enforcement
            if (!uiNodes.afterUpdateListener && cc.EventListenerCustom) {
                var customListener = cc.EventListenerCustom.create('director_after_update', function () {
                    ensureOverlayAttached();
                    applyTimeScaleNow();
                });
                disp.addEventListenerWithFixedPriority(customListener, 1);
                uiNodes.afterUpdateListener = customListener;
            }

            // 2) PC Keyboard Hotkeys (F7=T2S, F8=Mode2, F9=Cycle Speed, F10=Reset 1x, F11=Mode1, F12=Show/Hide UI)
            if (!uiNodes.kbListener && cc.EventListenerKeyboard) {
                var kb = cc.EventListenerKeyboard.create();
                var KC = (typeof cce !== 'undefined' && cce.KeyCode) ? cce.KeyCode : {};
                var KEY_F7 = KC.KEY_F7 !== undefined ? KC.KEY_F7 : 53;
                var KEY_F8 = KC.KEY_F8 !== undefined ? KC.KEY_F8 : 54;
                var KEY_F9 = KC.KEY_F9 !== undefined ? KC.KEY_F9 : 55;
                var KEY_F10 = KC.KEY_F10 !== undefined ? KC.KEY_F10 : 56;
                var KEY_F11 = KC.KEY_F11 !== undefined ? KC.KEY_F11 : 57;
                var KEY_F12 = KC.KEY_F12 !== undefined ? KC.KEY_F12 : 58;

                var onKeyDown = function (keyCode) {
                    if (keyCode === KEY_F9 || keyCode === 120) {
                        cyclePresetSpeed();
                    } else if (keyCode === KEY_F10 || keyCode === 121) {
                        setUserSpeed(1.0);
                    } else if (keyCode === KEY_F11 || keyCode === 122) {
                        toggleMode1();
                    } else if (keyCode === KEY_F8 || keyCode === 119) {
                        toggleMode2();
                    } else if (keyCode === KEY_F7 || keyCode === 118) {
                        toggleT2S();
                    } else if (keyCode === KEY_F12 || keyCode === 123) {
                        toggleUIVisible();
                    }
                };

                if (typeof kb.registerScriptHandler === 'function' && typeof cce !== 'undefined' && cce.Handler) {
                    kb.registerScriptHandler(onKeyDown, cce.Handler.EVENT_KEYBOARD_PRESSED);
                } else {
                    kb.onKeyPressed = onKeyDown;
                }
                disp.addEventListenerWithFixedPriority(kb, 1);
                uiNodes.kbListener = kb;
            }
        } catch (_) {}
    }

    // -------------------------------------------------------------------------
    // Bootstrap Entry
    // -------------------------------------------------------------------------
    loadConfig();
    installCdnPatchHooks();
    installConsoleDiagHook();
    setupLocalizationTraps();
    setupModuleLoaderTrap();
    installCocosLabelT2SHooks();
    installCocosActionHooks();
    installInputAndTickListeners();
})();
