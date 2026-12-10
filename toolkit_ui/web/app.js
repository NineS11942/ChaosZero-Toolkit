(() => {
  "use strict";

  const REPO_URL = "https://github.com/NineS11942/ChaosZero-Toolkit";

  const LEVEL_TAG = {
    info: { label: "INFO", cls: "log-tag-info" },
    ok: { label: "OK", cls: "log-tag-ok" },
    warn: { label: "WARN", cls: "log-tag-warn" },
    error: { label: "ERR", cls: "log-tag-error" },
    step: { label: "STEP", cls: "log-tag-step" },
  };

  /* Preserved default preset for speedmod_preset.json (adjustable in-game via F12 floating UI) */
  const DEFAULT_PRESET = {
    speed: 2.0,
    mode1: false,
    mode2: false,
    t2s: true,
    autoGuard: true,
    uiVisible: true,
  };

  const state = {
    preset: { ...DEFAULT_PRESET },
    status: null,
    isBusy: false,
    isPatched: false,
    exeExists: false,
    sessionValid: false,
    sessionRegion: "",
    isAdmin: true,
    loginPending: false,
    loginAttemptActive: false,
    loginCancelling: false,
    previewMode: false,
    updateUrl: REPO_URL + "/releases/latest",
    otpChallenge: null,
  };

  const $ = (id) => document.getElementById(id);

  const el = {
    titleDragArea: $("titleDragArea"),
    btnWinMin: $("btnWinMin"),
    btnWinMax: $("btnWinMax"),
    iconWinMax: $("iconWinMax"),
    iconWinRestore: $("iconWinRestore"),
    btnWinClose: $("btnWinClose"),
    resizeGrip: $("resizeGrip"),
    inputGameBin: $("inputGameBin"),
    btnAdminWarn: $("btnAdminWarn"),
    btnUpdateNotice: $("btnUpdateNotice"),
    updateNoticeLabel: $("updateNoticeLabel"),
    btnDonate: $("btnDonate"),
    btnRelogin: $("btnRelogin"),
    btnReloginLabel: $("btnReloginLabel"),
    btnRefresh: $("btnRefresh"),
    btnBrowse: $("btnBrowse"),
    btnAutoFind: $("btnAutoFind"),
    deckIndicator: $("deckIndicator"),
    deckTitle: $("deckTitle"),
    deckDesc: $("deckDesc"),
    stExeVal: $("stExeVal"),
    stExeSub: $("stExeSub"),
    stProcVal: $("stProcVal"),
    stProcSub: $("stProcSub"),
    stZhtVal: $("stZhtVal"),
    stZhtSub: $("stZhtSub"),
    cellAuth: $("cellAuth"),
    stAuthVal: $("stAuthVal"),
    stAuthSub: $("stAuthSub"),
    btnDeckLogin: $("btnDeckLogin"),
    btnInstall: $("btnInstall"),
    btnInstallLabel: $("btnInstallLabel"),
    btnLaunch: $("btnLaunch"),
    btnLaunchLabel: $("btnLaunchLabel"),
    btnOpenRepo: $("btnOpenRepo"),
    btnRestore: $("btnRestore"),
    progressText: $("progressText"),
    progressPct: $("progressPct"),
    progressTrack: $("progressTrack"),
    progressFill: $("progressFill"),
    btnClearLog: $("btnClearLog"),
    logBox: $("logBox"),
    modalBackdrop: $("modalBackdrop"),
    modalTitle: $("modalTitle"),
    modalBody: $("modalBody"),
    modalActions: $("modalActions"),
    donateBackdrop: $("donateBackdrop"),
    btnDonateRepo: $("btnDonateRepo"),
    btnDonateClose: $("btnDonateClose"),
    loginBackdrop: $("loginBackdrop"),
    btnLoginClose: $("btnLoginClose"),
    tabLoginStove: $("tabLoginStove"),
    tabLoginGoogle: $("tabLoginGoogle"),
    paneLoginStove: $("paneLoginStove"),
    paneLoginGoogle: $("paneLoginGoogle"),
    inputStoveId: $("inputStoveId"),
    inputStovePwd: $("inputStovePwd"),
    loginOtpBox: $("loginOtpBox"),
    inputStoveOtp: $("inputStoveOtp"),
    loginOtpHint: $("loginOtpHint"),
    loginFeedback: $("loginFeedback"),
    loginGoogleFeedback: $("loginGoogleFeedback"),
    btnLoginCancel: $("btnLoginCancel"),
    btnLoginSubmit: $("btnLoginSubmit"),
    btnLoginGoogleCancel: $("btnLoginGoogleCancel"),
    btnLoginGoogle: $("btnLoginGoogle"),
    toast: $("toast"),
  };

  let toastTimer = null;
  let activeModalClose = null;

  function hasBackend() {
    return Boolean(window.pywebview && window.pywebview.api);
  }

  function api() {
    return window.pywebview.api;
  }

  function collectPreset() {
    return {
      ...DEFAULT_PRESET,
      ...state.preset,
      game_bin: el.inputGameBin.value.trim(),
    };
  }

  function applySettings(settings) {
    if (!settings || typeof settings !== "object") return;
    if (typeof settings.game_bin === "string") {
      el.inputGameBin.value = settings.game_bin;
    }
    ["speed", "mode1", "mode2", "t2s", "autoGuard", "uiVisible"].forEach((k) => {
      if (k in settings && settings[k] !== undefined && settings[k] !== null) {
        state.preset[k] = settings[k];
      }
    });
  }

  function setTelemetry(valEl, subEl, text, sub, tone) {
    valEl.textContent = text;
    if (tone) {
      valEl.dataset.tone = tone;
    } else {
      delete valEl.dataset.tone;
    }
    subEl.textContent = sub;
  }

  function setDeckSummary(title, desc, tone) {
    el.deckTitle.textContent = title;
    el.deckDesc.textContent = desc;
    if (tone) {
      el.deckIndicator.dataset.tone = tone;
    } else {
      delete el.deckIndicator.dataset.tone;
    }
  }

  function updateDeckAndActions(st, fullyPatched, pids) {
    state.isPatched = fullyPatched;
    state.exeExists = Boolean(st.exe_exists);

    el.btnRelogin.classList.toggle("btn-stove-alert", !state.sessionValid);
    if (el.btnReloginLabel) {
      el.btnReloginLabel.textContent = state.sessionValid ? "切换 STOVE 账号" : "登录 STOVE 账号";
    }

    if (!st.exe_exists) {
      const hasPath = Boolean(el.inputGameBin.value.trim());
      setDeckSummary(
        hasPath ? "未找到游戏主程序" : "请先定位游戏目录",
        "点击下方「自动扫描」快速检索，或点击「浏览目录」手动选择 ChaosZeroNightmare 安装路径。",
        hasPath ? "err" : "warn"
      );
      el.btnDeckLogin.hidden = true;
      el.btnInstall.className = "btn-primary";
      el.btnLaunch.className = "btn-secondary";
      el.btnInstallLabel.textContent = "一键安装补丁";
      el.btnLaunchLabel.textContent = state.sessionValid ? "免 STOVE 启动" : "需先登录 STOVE";
      return;
    }

    if (!fullyPatched) {
      if (st.exe_patched) {
        setDeckSummary(
          "补丁文件不完整",
          "主程序已含引导器但缺少 speedmod.js，点击右侧重新写入外置脚本即可恢复正常。",
          "warn"
        );
        el.btnInstallLabel.textContent = "修复并更新补丁";
      } else {
        setDeckSummary(
          "尚未安装补丁",
          "已检测到官方原版，一键完成无损注入与繁转简部署，局内按 F12 随时调节。",
          "info"
        );
        el.btnInstallLabel.textContent = "一键安装补丁";
      }
      el.btnInstall.className = "btn-primary";
      el.btnDeckLogin.hidden = state.sessionValid;
      el.btnDeckLogin.className = "btn-secondary";
      el.btnLaunch.className = "btn-secondary";
      el.btnLaunchLabel.textContent = state.sessionValid ? "免 STOVE 启动" : "需先登录 STOVE";
      return;
    }

    el.btnInstallLabel.textContent = pids.length > 0 ? "热更新脚本" : "更新补丁";

    if (!state.sessionValid) {
      el.btnDeckLogin.hidden = false;
      el.btnDeckLogin.className = "btn-primary";
      el.btnInstall.className = "btn-secondary";
      el.btnLaunch.className = "btn-secondary";
      el.btnLaunchLabel.textContent = "需先登录 STOVE";
      setDeckSummary(
        "请先登录 STOVE 账号",
        "补丁已就绪，支持 STOVE 账密或 Google 授权，登录后方可启动游戏。",
        "warn"
      );
      return;
    }

    el.btnDeckLogin.hidden = true;
    el.btnLaunch.className = "btn-primary";
    el.btnInstall.className = "btn-secondary";
    el.btnLaunchLabel.textContent = "免 STOVE 启动游戏";

    if (pids.length > 0) {
      const pidText = pids.slice(0, 2).map((p) => p[0]).join(", ");
      setDeckSummary(
        "游戏正在运行中",
        `检测到游戏进程 PID ${pidText}。可点击「热更新脚本」更新外置加速与汉化模块（重启生效）。`,
        "warn"
      );
    } else {
      setDeckSummary(
        "环境就绪，可直接启动",
        "补丁与 STOVE 凭证已就绪，点击右侧启动，局内按 F12 调节倍速与动画。",
        "ok"
      );
    }
  }

  function syncInteractiveDisabled() {
    document.querySelectorAll("[data-lockable]").forEach((node) => {
      node.disabled = state.isBusy;
    });
    const launchBlocked = state.isBusy || !state.sessionValid || !state.exeExists;
    el.btnLaunch.disabled = launchBlocked;
    if (!state.exeExists) {
      el.btnLaunch.title = "请先定位游戏目录";
    } else if (!state.sessionValid) {
      el.btnLaunch.title = "请先登录 STOVE 账号后再启动游戏";
    } else {
      el.btnLaunch.title = "";
    }
  }

  function applyStatus(st, applyPreset = false) {
    if (!st) return;
    state.status = { ...st };

    if (st.bin_dir) {
      el.inputGameBin.value = st.bin_dir;
    }

    let fullyPatched = false;
    if (!st.exe_exists) {
      setTelemetry(el.stExeVal, el.stExeSub, "未找到主程序", "请检查 bin 目录", "err");
    } else if (st.exe_patched && st.speedmod_js_exists) {
      fullyPatched = true;
      setTelemetry(
        el.stExeVal,
        el.stExeSub,
        "已安装",
        st.orig_backup_exists ? ".orig 原版备份完好" : "无 .orig 备份",
        "ok"
      );
    } else if (st.exe_patched) {
      setTelemetry(el.stExeVal, el.stExeSub, "仅含引导器", "缺少 speedmod.js", "warn");
    } else {
      setTelemetry(el.stExeVal, el.stExeSub, "官方原版", "尚未注入补丁", "info");
    }

    const pids = Array.isArray(st.running_pids) ? st.running_pids : [];
    if (pids.length > 0) {
      const pidText = pids.slice(0, 2).map((p) => p[0]).join(", ");
      setTelemetry(el.stProcVal, el.stProcSub, "运行中", `PID ${pidText}`, "warn");
    } else {
      setTelemetry(el.stProcVal, el.stProcSub, "未运行", "可安全读写主程序", "ok");
    }

    if (st.ssra_exists && st.zht_chunks_count > 0) {
      const bv = st.build_version || "";
      const verTag = /^\d+$/.test(bv) ? `b${bv}` : (bv || "SSRA");
      setTelemetry(el.stZhtVal, el.stZhtSub, "繁中就绪", `${verTag} · ${st.zht_chunks_count} 卷`, "ok");
    } else if (st.ssra_exists) {
      setTelemetry(el.stZhtVal, el.stZhtSub, "缺少繁中卷", "未检出 lang_zht 分卷", "warn");
    } else {
      setTelemetry(el.stZhtVal, el.stZhtSub, "待热更下载", "首次进游戏后生成", "warn");
    }

    state.sessionValid = Boolean(st.session_valid);
    state.sessionRegion = st.session_valid ? String(st.session_region || "GL") : "";
    if (st.session_valid) {
      setTelemetry(el.stAuthVal, el.stAuthSub, "凭证有效", `区域 ${state.sessionRegion} · 点击切换`, "ok");
      el.cellAuth.classList.remove("is-alert");
    } else {
      setTelemetry(el.stAuthVal, el.stAuthSub, "未登录 · 点此登录", "登录后方可启动游戏", "warn");
      el.cellAuth.classList.add("is-alert");
    }

    updateDeckAndActions(st, fullyPatched, pids);
    syncInteractiveDisabled();

    if (applyPreset && st.preset && Object.keys(st.preset).length > 0) {
      applySettings(st.preset);
    }
  }

  function setBusy(busy) {
    state.isBusy = Boolean(busy);
    syncInteractiveDisabled();
    el.btnRefresh.classList.toggle("is-spinning", state.isBusy);
  }

  function setProgress(val, text) {
    const clamped = Math.max(0, Math.min(1, Number(val) || 0));
    const pct = Math.round(clamped * 100);
    el.progressFill.style.width = `${pct}%`;
    el.progressFill.classList.toggle("is-done", pct >= 100);
    el.progressPct.textContent = `${pct}%`;
    el.progressTrack.setAttribute("aria-valuenow", String(pct));
    if (typeof text === "string" && text.length > 0) {
      el.progressText.textContent = text;
    }
  }

  function appendLog(ts, level, msg) {
    const meta = LEVEL_TAG[level] || LEVEL_TAG.info;
    const line = document.createElement("span");
    line.className = "log-line";

    const tsSpan = document.createElement("span");
    tsSpan.className = "log-ts";
    tsSpan.textContent = `[${ts}] `;

    const tagSpan = document.createElement("span");
    tagSpan.className = meta.cls;
    tagSpan.textContent = `[${meta.label}] `;

    line.appendChild(tsSpan);
    line.appendChild(tagSpan);
    line.appendChild(document.createTextNode(msg));

    el.logBox.appendChild(line);
    el.logBox.scrollTop = el.logBox.scrollHeight;
  }

  function appendRawLog(text) {
    const chunk = document.createElement("span");
    chunk.textContent = text;
    el.logBox.appendChild(chunk);
    el.logBox.scrollTop = el.logBox.scrollHeight;
  }

  function nowTs() {
    const d = new Date();
    return [d.getHours(), d.getMinutes(), d.getSeconds()]
      .map((n) => String(n).padStart(2, "0"))
      .join(":");
  }

  function showToast(msg, tone = "ok") {
    el.toast.textContent = msg;
    el.toast.dataset.tone = tone;
    el.toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.toast.hidden = true;
    }, 2600);
  }

  function closeModal() {
    el.modalBackdrop.hidden = true;
    if (!el.loginBackdrop.hidden) {
      activeModalClose = requestCloseLoginModal;
    } else if (!el.donateBackdrop.hidden) {
      activeModalClose = closeDonateModal;
    } else {
      activeModalClose = null;
    }
  }

  function closeDonateModal() {
    el.donateBackdrop.hidden = true;
    if (activeModalClose === closeDonateModal) {
      activeModalClose = null;
    }
  }

  function setLoginFeedback(targetEl, msg, tone = "info") {
    if (!msg) {
      targetEl.hidden = true;
      targetEl.textContent = "";
      return;
    }
    targetEl.textContent = msg;
    targetEl.dataset.tone = tone;
    targetEl.hidden = false;
  }

  function setLoginSubmitting(submitting) {
    state.loginPending = Boolean(submitting);
    el.inputStoveId.disabled = state.loginPending;
    el.inputStovePwd.disabled = state.loginPending;
    el.inputStoveOtp.disabled = state.loginPending;
    el.btnLoginSubmit.disabled = state.loginPending;
    el.btnLoginGoogle.disabled = state.loginPending;
    el.tabLoginStove.disabled = state.loginPending;
    el.tabLoginGoogle.disabled = state.loginPending;
    el.btnLoginCancel.textContent = state.loginPending ? "取消登录" : "取消";
    el.btnLoginGoogleCancel.textContent = state.loginPending ? "取消登录" : "取消";
    if (state.loginPending) {
      el.btnLoginSubmit.textContent = state.otpChallenge ? "正在校验验证码..." : "正在登录...";
      el.btnLoginGoogle.textContent = "等待浏览器授权...";
    } else {
      el.btnLoginSubmit.textContent = state.otpChallenge ? "验证并完成登录" : "登录并保存凭证";
      el.btnLoginGoogle.textContent = "打开浏览器进行 Google 登录";
    }
  }

  function switchLoginTab(mode) {
    if (state.loginPending) return;
    const isStove = mode !== "google";
    el.tabLoginStove.classList.toggle("is-active", isStove);
    el.tabLoginStove.setAttribute("aria-selected", String(isStove));
    el.tabLoginGoogle.classList.toggle("is-active", !isStove);
    el.tabLoginGoogle.setAttribute("aria-selected", String(!isStove));
    el.paneLoginStove.hidden = !isStove;
    el.paneLoginGoogle.hidden = isStove;
    if (isStove) {
      (state.otpChallenge ? el.inputStoveOtp : el.inputStoveId).focus();
    }
  }

  function closeLoginModal() {
    el.loginBackdrop.hidden = true;
    state.otpChallenge = null;
    state.loginAttemptActive = false;
    el.loginOtpBox.hidden = true;
    el.inputStoveOtp.value = "";
    el.btnLoginClose.disabled = false;
    el.btnLoginCancel.disabled = false;
    el.btnLoginGoogleCancel.disabled = false;
    setLoginFeedback(el.loginFeedback, "");
    setLoginFeedback(el.loginGoogleFeedback, "");
    setLoginSubmitting(false);
    if (activeModalClose === requestCloseLoginModal || activeModalClose === closeLoginModal) {
      activeModalClose = !el.modalBackdrop.hidden ? closeModal : null;
    }
  }

  async function requestCloseLoginModal() {
    if (state.loginCancelling) return;
    const wasPending = state.loginPending || state.loginAttemptActive;
    if (wasPending) {
      state.loginCancelling = true;
      el.btnLoginClose.disabled = true;
      el.btnLoginCancel.disabled = true;
      el.btnLoginGoogleCancel.disabled = true;
      el.btnLoginCancel.textContent = "正在取消...";
      el.btnLoginGoogleCancel.textContent = "正在取消...";
      try {
        if (hasBackend() && typeof api().cancel_login === "function") {
          await api().cancel_login();
        }
      } catch (_) {
        // Ignore bridge errors while cancelling
      } finally {
        state.loginCancelling = false;
        state.loginAttemptActive = false;
        el.btnLoginClose.disabled = false;
        el.btnLoginCancel.disabled = false;
        el.btnLoginGoogleCancel.disabled = false;
      }
      closeLoginModal();
      showToast("已取消登录", "warn");
      return;
    }
    state.loginAttemptActive = false;
    closeLoginModal();
  }

  function openLoginModal() {
    closeModal();
    closeDonateModal();
    state.otpChallenge = null;
    state.loginAttemptActive = false;
    el.loginOtpBox.hidden = true;
    el.inputStoveOtp.value = "";
    setLoginFeedback(el.loginFeedback, "");
    setLoginFeedback(el.loginGoogleFeedback, "");
    setLoginSubmitting(false);
    el.loginBackdrop.hidden = false;
    activeModalClose = requestCloseLoginModal;
    switchLoginTab("stove");
  }

  function openAdminWarningModal() {
    if (state.isBusy) return;
    openModal({
      title: "建议以管理员身份运行",
      body: "检测到当前未以管理员权限启动。安装/还原补丁或免 STOVE 启动游戏时可能被系统权限拦截，建议一键提权重启。",
      actions: [
        { label: "暂不提权", style: "outline" },
        {
          label: "以管理员身份重启",
          style: "primary",
          onClick: async () => {
            if (!hasBackend() || typeof api().restart_as_admin !== "function") {
              showToast("提权重启仅在桌面端运行可用", "warn");
              return;
            }
            const res = await api().restart_as_admin();
            if (res && res.ok === false) {
              showToast(res.error || "未能获取管理员权限", "warn");
            }
          },
        },
      ],
    });
  }

  function openDonateModal() {
    closeModal();
    closeLoginModal();
    el.donateBackdrop.hidden = false;
    activeModalClose = closeDonateModal;
    el.btnDonateClose.focus();
  }

  async function openExternalUrl(url) {
    const target = url || REPO_URL;
    if (hasBackend() && typeof api().open_external_url === "function") {
      await api().open_external_url(target);
      return;
    }
    window.open(target, "_blank", "noopener,noreferrer");
  }

  function openModal({ title, body, actions }) {
    closeDonateModal();
    el.modalTitle.textContent = title || "提示";
    el.modalBody.textContent = body || "";
    el.modalActions.innerHTML = "";

    const list = Array.isArray(actions) && actions.length
      ? actions
      : [{ label: "确定", style: "primary", onClick: closeModal }];

    list.forEach((act) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = act.label;
      if (act.style === "primary") {
        btn.className = "btn-primary";
      } else if (act.style === "danger") {
        btn.className = "btn-danger-solid";
      } else {
        btn.className = "btn-outline";
      }
      btn.addEventListener("click", () => {
        closeModal();
        if (typeof act.onClick === "function") act.onClick();
      });
      el.modalActions.appendChild(btn);
    });

    activeModalClose = closeModal;
    el.modalBackdrop.hidden = false;
    const focusBtn = el.modalActions.querySelector("button:last-child");
    if (focusBtn) focusBtn.focus();
  }

  window.__onBackendEvent = function (eventType, payload) {
    const data = payload || {};
    switch (eventType) {
      case "log":
        appendLog(data.ts || nowTs(), data.level || "info", data.msg || "");
        break;
      case "raw_log":
        appendRawLog(data.text || "");
        break;
      case "progress":
        setProgress(data.value, data.text);
        break;
      case "busy":
        if (state.loginCancelling && data.busy) break;
        setBusy(data.busy);
        break;
      case "status":
        applyStatus(data.status, Boolean(data.applyPreset));
        break;
      case "toast":
        showToast(data.msg || "", data.tone || "ok");
        break;
      case "modal":
        openModal({
          title: data.title || "提示",
          body: data.body || "",
          actions: [{ label: "知道了", style: "primary" }],
        });
        break;
      case "update_available":
        if (data.version) {
          state.updateUrl = data.url || (REPO_URL + "/releases/latest");
          el.updateNoticeLabel.textContent = `发现新版 ${data.version}`;
          el.btnUpdateNotice.hidden = false;
          appendLog(
            nowTs(),
            "ok",
            `检测到新版本 ${data.version}，可点击右上角按钮前往 GitHub 免费更新: ${state.updateUrl}`
          );
        }
        break;
      case "stove_login_result":
        handleStoveLoginResult(data);
        break;
      default:
        break;
    }
  };

  function wireEvents() {
    el.btnClearLog.addEventListener("click", () => {
      el.logBox.innerHTML = "";
    });

    /* Classic Windows 3 buttons + native frameless drag/resize */
    el.titleDragArea.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0 || ev.detail >= 2) return;
      if (hasBackend() && typeof api().win_drag === "function") {
        api().win_drag();
      }
    });
    el.titleDragArea.addEventListener("dblclick", onToggleMaximize);
    el.btnWinMin.addEventListener("click", () => {
      if (hasBackend() && typeof api().win_minimize === "function") api().win_minimize();
    });
    el.btnWinMax.addEventListener("click", onToggleMaximize);
    el.btnWinClose.addEventListener("click", () => {
      if (hasBackend() && typeof api().win_close === "function") api().win_close();
    });
    el.resizeGrip.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0) return;
      if (hasBackend() && typeof api().win_resize === "function") api().win_resize("se");
    });

    el.inputGameBin.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        onRefreshStatus();
      }
    });

    el.btnAdminWarn.addEventListener("click", openAdminWarningModal);
    el.btnUpdateNotice.addEventListener("click", () => openExternalUrl(state.updateUrl));
    el.btnDonate.addEventListener("click", openDonateModal);
    el.btnDonateClose.addEventListener("click", closeDonateModal);
    el.btnDonateRepo.addEventListener("click", () => openExternalUrl(REPO_URL));
    el.btnOpenRepo.addEventListener("click", () => openExternalUrl(REPO_URL));
    el.btnRefresh.addEventListener("click", onRefreshStatus);
    el.btnBrowse.addEventListener("click", onBrowse);
    el.btnAutoFind.addEventListener("click", onAutoFind);
    el.btnDeckLogin.addEventListener("click", onReloginStove);
    el.btnInstall.addEventListener("click", onInstallPatch);
    el.btnLaunch.addEventListener("click", onDirectLaunch);
    el.btnRelogin.addEventListener("click", onReloginStove);
    el.cellAuth.addEventListener("click", onReloginStove);
    el.cellAuth.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        onReloginStove();
      }
    });
    el.btnRestore.addEventListener("click", onRestoreVanilla);

    el.modalBackdrop.addEventListener("click", (ev) => {
      if (ev.target === el.modalBackdrop && activeModalClose) {
        activeModalClose();
      }
    });

    el.donateBackdrop.addEventListener("click", (ev) => {
      if (ev.target === el.donateBackdrop) {
        closeDonateModal();
      }
    });

    el.loginBackdrop.addEventListener("click", (ev) => {
      if (ev.target === el.loginBackdrop) {
        requestCloseLoginModal();
      }
    });
    el.btnLoginClose.addEventListener("click", requestCloseLoginModal);
    el.btnLoginCancel.addEventListener("click", requestCloseLoginModal);
    el.btnLoginGoogleCancel.addEventListener("click", requestCloseLoginModal);
    el.tabLoginStove.addEventListener("click", () => switchLoginTab("stove"));
    el.tabLoginGoogle.addEventListener("click", () => switchLoginTab("google"));
    el.paneLoginStove.addEventListener("submit", onSubmitStovePassword);
    el.btnLoginGoogle.addEventListener("click", onTriggerGoogleLogin);

    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && activeModalClose) {
        if (activeModalClose === requestCloseLoginModal || activeModalClose === closeModal || !state.isBusy) {
          activeModalClose();
        }
      }
    });
  }

  async function onToggleMaximize() {
    if (!hasBackend() || typeof api().win_toggle_maximize !== "function") return;
    const res = await api().win_toggle_maximize();
    const isMax = Boolean(res && res.maximized);
    el.iconWinMax.classList.toggle("is-hidden", isMax);
    el.iconWinRestore.classList.toggle("is-hidden", !isMax);
  }

  async function onRefreshStatus() {
    if (state.isBusy) return;
    const raw = el.inputGameBin.value.trim();
    if (!raw) {
      appendLog(nowTs(), "warn", "请先选择或自动扫描游戏目录。");
      showToast("请先指定游戏目录", "warn");
      return;
    }
    if (!hasBackend()) {
      appendLog(nowTs(), "info", "预览模式：环境状态已刷新。");
      showToast("状态已刷新", "ok");
      return;
    }
    const res = await api().refresh_status(raw);
    if (res && res.status) {
      applyStatus(res.status, false);
      showToast("状态已刷新", "ok");
    }
  }

  async function onBrowse() {
    if (state.isBusy) return;
    if (!hasBackend()) {
      showToast("浏览目录仅在桌面端运行可用", "warn");
      return;
    }
    const res = await api().browse_game_dir(el.inputGameBin.value.trim());
    if (res && res.status) {
      applyStatus(res.status, true);
    }
  }

  async function onAutoFind() {
    if (state.isBusy) return;
    if (!hasBackend()) {
      appendLog(nowTs(), "ok", "预览模式：已定位 C:\\Games\\ChaosZeroNightmare\\bin");
      showToast("已定位游戏目录", "ok");
      return;
    }
    await api().auto_find_game_dir();
  }

  async function onInstallPatch() {
    if (state.isBusy) return;
    const preset = collectPreset();
    if (!hasBackend()) {
      setProgress(1.0, "预览模式：补丁与繁转简脚本已部署");
      appendLog(nowTs(), "ok", "预览模式：模拟完成无损补丁注入。");
      applyStatus({ ...PREVIEW_STATUS, exe_patched: true, speedmod_js_exists: true }, false);
      showToast("补丁部署完成", "ok");
      return;
    }
    await api().install_patch(preset);
  }

  function handleStoveLoginResult(data) {
    if (state.loginCancelling) return;
    const st = String(data.status || "");
    const isOk = st === "ok" || data.ok === true;
    if (isOk) {
      const region = String(data.region || state.sessionRegion || "GL");
      state.sessionValid = true;
      state.sessionRegion = region;
      state.loginAttemptActive = false;
      el.inputStovePwd.value = "";
      closeLoginModal();
      setTelemetry(
        el.stAuthVal,
        el.stAuthSub,
        "凭证有效",
        `区域 ${region} · 点击切换`,
        "ok"
      );
      el.cellAuth.classList.remove("is-alert");
      el.btnRelogin.classList.remove("btn-stove-alert");
      if (el.btnReloginLabel) el.btnReloginLabel.textContent = "切换 STOVE 账号";
      if (state.status) {
        state.status = {
          ...state.status,
          session_valid: true,
          session_region: region,
        };
        const fullyPatched = Boolean(
          state.status.exe_exists && state.status.exe_patched && state.status.speedmod_js_exists
        );
        const pids = Array.isArray(state.status.running_pids) ? state.status.running_pids : [];
        updateDeckAndActions(state.status, fullyPatched, pids);
      } else {
        updateDeckAndActions(
          {
            exe_exists: state.exeExists,
            exe_patched: state.isPatched,
            speedmod_js_exists: state.isPatched,
            running_pids: [],
            session_valid: true,
            session_region: region,
          },
          state.isPatched,
          []
        );
      }
      syncInteractiveDisabled();
      return;
    }

    if (el.loginBackdrop.hidden && !state.loginAttemptActive) return;
    state.loginAttemptActive = false;
    setLoginSubmitting(false);
    if (st === "otp_required") {
      state.otpChallenge = {
        authorization_code: data.authorization_code || "",
        session: data.session || "",
        verify_type: data.verify_type || "OTP",
      };
      el.loginOtpBox.hidden = false;
      const hint = data.verify_code
        ? `请在 STOVE App 确认数字 ${data.verify_code}，或输入 6 位动态验证码后点击确认。`
        : "该账号已开启二步验证，请输入 6 位动态验证码后点击确认。";
      el.loginOtpHint.textContent = hint;
      el.btnLoginSubmit.textContent = "验证并完成登录";
      setLoginFeedback(el.loginFeedback, data.message || "需要二步验证", "warn");
      el.inputStoveOtp.focus();
      return;
    }

    const msg = data.message || "登录未完成，请重试。";
    const tone = st === "cancelled" ? "warn" : "err";
    if (data.method === "google") {
      setLoginFeedback(el.loginGoogleFeedback, msg, tone);
    } else {
      setLoginFeedback(el.loginFeedback, msg, tone);
    }
  }

  async function onDirectLaunch() {
    if (state.isBusy) return;
    if (!state.sessionValid) {
      showToast("请先登录 STOVE 账号后再启动游戏", "warn");
      openLoginModal();
      return;
    }
    const preset = collectPreset();
    if (!hasBackend()) {
      setProgress(1.0, "预览模式：模拟免 STOVE 启动完成");
      appendLog(nowTs(), "ok", "预览模式：免 STOVE 直连启动命令已触发。");
      showToast("游戏启动指令已发送", "ok");
      return;
    }
    await api().direct_launch(preset);
  }

  function onReloginStove() {
    if (state.isBusy) return;
    openLoginModal();
  }

  async function onSubmitStovePassword(ev) {
    ev.preventDefault();
    if (state.isBusy || state.loginPending || state.loginCancelling) return;

    if (state.otpChallenge) {
      const otpCode = el.inputStoveOtp.value.trim();
      setLoginFeedback(el.loginFeedback, "正在校验二步验证码...", "info");
      state.loginAttemptActive = true;
      setLoginSubmitting(true);
      if (!hasBackend()) {
        setTimeout(() => {
          if (!state.loginAttemptActive) return;
          handleStoveLoginResult({ status: "ok", method: "stove", region: "HK" });
        }, 400);
        return;
      }
      const res = await api().verify_stove_otp(
        state.otpChallenge.authorization_code,
        state.otpChallenge.session,
        state.otpChallenge.verify_type,
        otpCode,
        el.inputGameBin.value.trim()
      );
      if (res && res.ok === false) {
        state.loginAttemptActive = false;
        setLoginSubmitting(false);
        setLoginFeedback(el.loginFeedback, res.error || "校验失败", "err");
      }
      return;
    }

    const uid = el.inputStoveId.value.trim();
    const pwd = el.inputStovePwd.value;
    if (!uid || !pwd) {
      setLoginFeedback(el.loginFeedback, "请填写 STOVE 账号与密码。", "warn");
      (!uid ? el.inputStoveId : el.inputStovePwd).focus();
      return;
    }

    setLoginFeedback(el.loginFeedback, "正在校验账号，如触发风控将自动弹出 STOVE 安全验证窗口...", "info");
    state.loginAttemptActive = true;
    setLoginSubmitting(true);
    if (!hasBackend()) {
      setTimeout(() => {
        if (!state.loginAttemptActive) return;
        appendLog(nowTs(), "ok", "预览模式：模拟 STOVE 账密登录完成。");
        handleStoveLoginResult({ status: "ok", method: "stove", region: "HK" });
      }, 400);
      return;
    }

    const res = await api().login_stove_password(uid, pwd, el.inputGameBin.value.trim());
    if (res && res.ok === false) {
      state.loginAttemptActive = false;
      setLoginSubmitting(false);
      setLoginFeedback(el.loginFeedback, res.error || "提交失败", "err");
    }
  }

  async function onTriggerGoogleLogin() {
    if (state.isBusy || state.loginPending || state.loginCancelling) return;
    setLoginFeedback(el.loginGoogleFeedback, "正在打开系统默认浏览器，请在网页中完成 Google 登录...", "info");
    state.loginAttemptActive = true;
    setLoginSubmitting(true);
    if (!hasBackend()) {
      appendLog(nowTs(), "step", "预览模式：拉起浏览器进行 Google 授权。");
      setTimeout(() => {
        if (!state.loginAttemptActive) return;
        handleStoveLoginResult({ status: "ok", method: "google", region: "HK" });
      }, 400);
      return;
    }
    const res = await api().relogin_stove(el.inputGameBin.value.trim());
    if (res && res.ok === false) {
      state.loginAttemptActive = false;
      setLoginSubmitting(false);
      setLoginFeedback(el.loginGoogleFeedback, "当前有任务正在执行，请稍候。", "warn");
    }
  }

  function onRestoreVanilla() {
    if (state.isBusy) return;
    const raw = el.inputGameBin.value.trim();
    if (!raw) {
      openModal({
        title: "缺少游戏目录",
        body: "请先选择或自动扫描 ChaosZeroNightmare 游戏目录。",
      });
      return;
    }
    openModal({
      title: "确认纯净还原",
      body: "确定将游戏主程序还原为官方纯净原版 (.orig)，并移除外置加速与繁转简脚本吗？",
      actions: [
        { label: "取消", style: "outline" },
        {
          label: "确认还原原版",
          style: "danger",
          onClick: async () => {
            if (!hasBackend()) {
              applyStatus({ ...PREVIEW_STATUS, exe_patched: false, speedmod_js_exists: false }, false);
              appendLog(nowTs(), "ok", "预览模式：已模拟还原为官方纯净原版。");
              showToast("已还原为官方原版", "ok");
              return;
            }
            await api().restore_vanilla(raw);
          },
        },
      ],
    });
  }

  const PREVIEW_STATUS = {
    bin_dir: "C:\\Games\\ChaosZeroNightmare\\bin",
    exe_exists: true,
    exe_patched: true,
    orig_backup_exists: true,
    speedmod_js_exists: true,
    running_pids: [],
    ssra_exists: true,
    zht_chunks_count: 14,
    build_version: "1.0.885 (b10885)",
    session_valid: true,
    session_region: "HK",
  };

  async function bootstrap() {
    wireEvents();

    if (hasBackend()) {
      try {
        const res = await api().init_app();
        if (res) {
          if (res.settings) applySettings(res.settings);
          if (res.status) {
            applyStatus(res.status, true);
          } else {
            applyStatus({ exe_exists: false, running_pids: [] }, false);
          }
          if (Array.isArray(res.logs)) {
            res.logs.forEach((item) => appendLog(item.ts, item.level, item.msg));
          }
          state.isAdmin = res.is_admin !== false;
          el.btnAdminWarn.hidden = state.isAdmin;
          if (!state.isAdmin) {
            openAdminWarningModal();
          }
        }
      } catch (err) {
        appendLog(nowTs(), "error", `初始化失败: ${err}`);
      }
      return;
    }

    state.previewMode = true;
    const qp = new URLSearchParams(window.location.search);
    const previewStatus = { ...PREVIEW_STATUS };
    if (qp.get("unauth") === "1") {
      previewStatus.session_valid = false;
      previewStatus.session_region = "";
    }
    if (qp.get("unpatched") === "1") {
      previewStatus.exe_patched = false;
      previewStatus.speedmod_js_exists = false;
    }
    applyStatus(previewStatus, false);
    state.isAdmin = qp.get("nonadmin") !== "1";
    el.btnAdminWarn.hidden = state.isAdmin;
    appendLog(nowTs(), "info", "ChaosZero Toolkit v3.2.3 完全免费开源 (github.com/NineS11942/ChaosZero-Toolkit)，付费购得请立即退款。");
    appendLog(nowTs(), "ok", "已自动识别游戏目录: C:\\Games\\ChaosZeroNightmare\\bin");
    appendLog(nowTs(), "info", "状态刷新完成: EXE=已注入, 繁中分卷=14, 运行进程=0");
    if (!state.isAdmin) {
      appendLog(nowTs(), "warn", "当前未以管理员身份运行，修改游戏目录或免 STOVE 启动可能因权限不足失败，建议点击顶栏提权重启。");
      if (qp.get("modal") === "admin") {
        openAdminWarningModal();
      }
    }
    if (qp.get("modal") === "login") {
      openLoginModal();
    }
  }

  let booted = false;
  function startOnce() {
    if (booted) return;
    booted = true;
    bootstrap();
  }

  window.addEventListener("pywebviewready", startOnce);
  window.addEventListener("DOMContentLoaded", () => {
    if (hasBackend()) {
      startOnce();
    } else {
      setTimeout(startOnce, 180);
    }
  });
})();
