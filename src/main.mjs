import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import {
  loadConfig,
  saveConfig,
  VOICES,
  getVoiceLabel,
  VALID_RATES,
} from "./config.mjs";
import { SrtPreloader } from "./preloader.mjs";
import {
  cleanSubtitleText,
  containsMyanmar,
  looksLikeSensitiveSecret,
  redactForLog,
} from "./text-utils.mjs";
import { TranslatorManager } from "./translator.mjs";
import { TtsManager } from "./tts.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WIN_BRIDGE_SCRIPT = path.join(__dirname, "win-bridge.ps1");
const MAC_BRIDGE_SCRIPT = path.join(__dirname, "mac-bridge.mjs");

function resolvePowerShellBinary() {
  const sysRoot = process.env.SystemRoot || "C:\\Windows";
  const fullPath = path.join(sysRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return fs.existsSync(fullPath) ? fullPath : "powershell.exe";
}

class AppController {
  constructor() {
    this.config = loadConfig();
    this.tts = new TtsManager({ maxCacheItems: this.config.maxCacheItems });
    this.translator = new TranslatorManager({ maxCacheItems: 1000 });
    this.preloader = new SrtPreloader({
      tts: this.tts,
      translator: this.translator,
      onProgress: (status) => this._sendBridge({ cmd: "srt_status", status }),
      onLog: (line) => this.log(line),
    });

    this.bridge = null;
    this.lastSpokenText = "";
    this.lastTranslationText = "";
    this.currentRequestId = 0;
    this.activeAbort = null;
    this.isPlaying = false;
    this.shuttingDown = false;
    this._warmupTimer = null;
  }

  start() {
    const isMac = process.platform === "darwin";
    this.log("=========================================================");
    this.log(
      `  DaVinci Resolve 缅甸语字幕朗读 & 中文翻译器 v2.3 (${isMac ? "macOS" : "Windows"}) 已启动`
    );
    this.log(`  当前语音: ${getVoiceLabel(this.config.voice)} | 语速: ${this.config.rate}`);
    if (isMac) {
      this.log("  用法: 在达芬奇选中缅文按 Command+C 自动朗读并翻译；控制面板支持拖入 .srt 秒播");
    } else {
      this.log("  用法: 选中缅文按 Ctrl+C 或 Alt+点击字幕格朗读翻译；拖入 .srt 整本秒播");
      this.log("  快捷键: Alt+R重读 | Alt+S停止 | Alt+V换声 | Alt+P暂停 | Alt+[/]上下句");
    }
    this.log("=========================================================");

    this._spawnBridge();

    // 启动即后台预热 Edge 长连接，避免第一次 Ctrl+C 出现 3-4 秒冷握手延迟
    this.tts.warmup(this.config.voice).then((ok) => {
      if (ok && !this.shuttingDown) {
        this.log("[连接预热] Edge 语音通道已预热就绪");
      }
    });

    this._warmupTimer = setInterval(() => {
      if (!this.shuttingDown && !this.isPlaying) {
        this.tts.warmup(this.config.voice);
      }
    }, 50000);
    this._warmupTimer.unref?.();

    process.on("SIGINT", () => this.shutdown(0));
    process.on("SIGTERM", () => this.shutdown(0));
    process.on("uncaughtException", (err) => {
      this.log(`[未捕获异常] ${err?.stack || err}`);
    });
    process.on("unhandledRejection", (err) => {
      this.log(`[未处理异步异常] ${err?.stack || err}`);
    });
  }

  _spawnBridge() {
    if (process.platform === "win32") {
      const args = [
        "-NoProfile",
        "-STA",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        WIN_BRIDGE_SCRIPT,
      ];
      this.bridge = spawn(resolvePowerShellBinary(), args, {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
    } else if (process.platform === "darwin") {
      this.bridge = spawn(process.execPath, [MAC_BRIDGE_SCRIPT], {
        stdio: ["pipe", "pipe", "pipe"],
      });
    } else {
      this.log(`[错误] 当前操作系统 (${process.platform}) 暂不支持，仅支持 Windows 与 macOS。`);
      process.exit(1);
    }

    const rl = readline.createInterface({
      input: this.bridge.stdout,
      crlfDelay: Infinity,
    });

    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const msg = JSON.parse(trimmed);
        this._handleBridgeEvent(msg);
      } catch {
        this.log(`[Bridge] ${trimmed}`);
      }
    });

    this.bridge.stderr.on("data", (chunk) => {
      const text = chunk.toString("utf8").trim();
      if (text) {
        this.log(`[Bridge STDERR] ${text}`);
      }
    });

    this.bridge.on("exit", (code) => {
      if (!this.shuttingDown) {
        if (code && code !== 0) {
          this.log(`[错误] Windows 界面桥接进程异常退出 (exit=${code})`);
          this.shutdown(code);
        } else {
          this.shutdown(0);
        }
      }
    });
  }

  _sendBridge(payload) {
    if (!this.bridge || !this.bridge.stdin || this.bridge.stdin.destroyed) return;
    try {
      this.bridge.stdin.write(JSON.stringify(payload) + "\n", "utf8");
    } catch {
      // ignore broken pipe during shutdown
    }
  }

  _syncUiState(statusText = null, statusKind = null, detailText = null, syncText = false) {
    const payload = {
      cmd: "state",
      config: this.config,
      statusText,
      statusKind,
      detailText,
    };
    if (syncText) {
      payload.lastText = this.lastSpokenText;
    }
    this._sendBridge(payload);
  }

  _handleBridgeEvent(msg) {
    switch (msg.type) {
      case "ready": {
        const isMac = process.platform === "darwin";
        const hotkeyNote = isMac
          ? "在达芬奇按 Command+C 自动朗读并翻译 · 拖入 .srt 整本秒播"
          : Array.isArray(msg.failedHotkeys) && msg.failedHotkeys.length > 0
            ? `部分热键被占用(${msg.failedHotkeys.join(",")})，可用窗口按钮操作`
            : "Ctrl+C自动朗读翻译 · 拖入.srt整本秒播 · Alt+R重读 · Alt+S停止 · Alt+[/]上下句";
        this._syncUiState(
          this.config.enabled ? "监听中" : "已暂停",
          this.config.enabled ? "idle" : "paused",
          hotkeyNote
        );
        this._sendBridge({ cmd: "srt_status", status: this.preloader.getStatus() });
        break;
      }

      case "clipboard": {
        if (!this.config.enabled) return;
        const raw = typeof msg.text === "string" ? msg.text : "";
        const { text, truncated } = cleanSubtitleText(raw);
        if (!text) return;
        if (this.config.onlyMyanmar && !containsMyanmar(text)) {
          return;
        }
        if (looksLikeSensitiveSecret(text)) {
          this.log("[安全保护] 剪贴板检测到疑似密码/密钥/URL，已自动跳过不外发");
          this._syncUiState(null, null, "安全保护：检测到疑似密码/密钥/URL，已跳过朗读与外发");
          return;
        }
        this._speak(text, { source: "clipboard", truncated });
        break;
      }

      case "speak_manual": {
        const raw = typeof msg.text === "string" ? msg.text : "";
        const { text, truncated } = cleanSubtitleText(raw);
        if (!text) {
          this._syncUiState(
            this.config.enabled ? "监听中" : "已暂停",
            this.config.enabled ? "idle" : "paused",
            "文本框为空，请先复制或粘贴缅甸语字幕"
          );
          return;
        }
        this._speak(text, { source: "manual", truncated });
        break;
      }

      case "reread": {
        const target =
          typeof msg.text === "string" && msg.text.trim()
            ? cleanSubtitleText(msg.text).text
            : this.lastSpokenText;
        if (!target) {
          this._syncUiState(
            this.config.enabled ? "监听中" : "已暂停",
            this.config.enabled ? "idle" : "paused",
            "暂无可重读的字幕，请在达芬奇中选中缅文按 Ctrl+C"
          );
          return;
        }
        this._speak(target, { source: "reread", truncated: false });
        break;
      }

      case "load_srt": {
        this._handleLoadSrt(msg.filePath);
        break;
      }

      case "clear_srt": {
        this.preloader.clear();
        this._syncUiState(null, null, "已清除 SRT 预加载队列（已生成的缓存仍可秒播）");
        break;
      }

      case "srt_prev": {
        this._stepSrt(-1);
        break;
      }

      case "srt_next": {
        this._stepSrt(1);
        break;
      }

      case "stop": {
        this._stopCurrent("已停止朗读");
        break;
      }

      case "toggle_voice": {
        this.config.voice =
          this.config.voice === VOICES.female.id ? VOICES.male.id : VOICES.female.id;
        saveConfig(this.config);
        const label = getVoiceLabel(this.config.voice);
        this.log(`[切换语音] ${label}`);
        this.tts.warmup(this.config.voice);
        if (this.preloader.hasEntries) {
          this.preloader.restart(this.config);
        }
        this._syncUiState(
          this.isPlaying ? "朗读中" : this.config.enabled ? "监听中" : "已暂停",
          this.isPlaying ? "playing" : this.config.enabled ? "idle" : "paused",
          this.preloader.hasEntries
            ? `已切换为 ${label}，正在后台更新 SRT 缓存...`
            : `已切换为 ${label}`
        );
        break;
      }

      case "set_rate": {
        if (VALID_RATES.has(msg.rate)) {
          this.config.rate = msg.rate;
          saveConfig(this.config);
          this.log(`[调整语速] ${this.config.rate}`);
          if (this.preloader.hasEntries) {
            this.preloader.restart(this.config);
          }
          this._syncUiState(
            this.isPlaying ? "朗读中" : this.config.enabled ? "监听中" : "已暂停",
            this.isPlaying ? "playing" : this.config.enabled ? "idle" : "paused",
            this.preloader.hasEntries
              ? `语速已设为 ${this.config.rate}，正在后台更新 SRT 缓存...`
              : `语速已设为 ${this.config.rate}`
          );
        }
        break;
      }

      case "set_volume": {
        const vol = Number(msg.volume);
        if (Number.isFinite(vol)) {
          this.config.volume = Math.max(0, Math.min(100, Math.round(vol)));
          saveConfig(this.config);
          this._sendBridge({ cmd: "volume", volume: this.config.volume });
        }
        break;
      }

      case "toggle_enabled": {
        this.config.enabled = !this.config.enabled;
        saveConfig(this.config);
        this.log(`[监听状态] ${this.config.enabled ? "已开启" : "已暂停"}`);
        if (!this.config.enabled) {
          this._stopCurrent("剪贴板监听已暂停（按 Alt+P 恢复）");
        } else {
          this._syncUiState("监听中", "idle", "已恢复剪贴板自动监听");
        }
        break;
      }

      case "toggle_only_myanmar": {
        this.config.onlyMyanmar = Boolean(msg.value);
        saveConfig(this.config);
        this._syncUiState(
          this.isPlaying ? "朗读中" : this.config.enabled ? "监听中" : "已暂停",
          this.isPlaying ? "playing" : this.config.enabled ? "idle" : "paused",
          this.config.onlyMyanmar ? "已开启：仅朗读含缅甸语的字幕" : "已关闭过滤：朗读任意复制文本"
        );
        break;
      }

      case "toggle_translate": {
        this.config.translateToZh = Boolean(msg.value);
        saveConfig(this.config);
        this.log(`[中文翻译] ${this.config.translateToZh ? "已开启" : "已关闭"}`);
        this._syncUiState(
          this.isPlaying ? "朗读中" : this.config.enabled ? "监听中" : "已暂停",
          this.isPlaying ? "playing" : this.config.enabled ? "idle" : "paused",
          this.config.translateToZh ? "已开启同步翻译简体中文" : "已关闭中文翻译"
        );
        if (!this.config.translateToZh) {
          this._sendBridge({ cmd: "translation", text: "", meta: "已关闭" });
        } else {
          if (this.preloader.hasEntries) {
            this.preloader.restart(this.config);
          }
          if (this.lastSpokenText) {
            const reqId = this.currentRequestId;
            this._translateAndPush(this.lastSpokenText, reqId, this.activeAbort?.signal);
          }
        }
        break;
      }

      case "toggle_topmost": {
        this.config.topMost = Boolean(msg.value);
        saveConfig(this.config);
        this._syncUiState(
          null,
          null,
          this.config.topMost ? "窗口已置顶于达芬奇上方" : "已取消窗口置顶"
        );
        break;
      }

      case "toggle_alt_click": {
        this.config.altClickRead = Boolean(msg.value);
        saveConfig(this.config);
        this.log(`[Alt+点读] ${this.config.altClickRead ? "已开启" : "已关闭"}`);
        const calibrated = this.config.inspectorX !== null && this.config.inspectorY !== null;
        const hint = !this.config.altClickRead
          ? "已关闭 Alt+点击字幕格自动读"
          : calibrated
            ? "已开启：在达芬奇按住 Alt 单击字幕格即可自动读"
            : "已开启 Alt+点读，请先点一次“🎯 定位字幕框”标定右侧字幕框位置";
        this._syncUiState(null, null, hint);
        break;
      }

      case "set_inspector_point": {
        const x = Number(msg.x);
        const y = Number(msg.y);
        if (Number.isFinite(x) && Number.isFinite(y)) {
          this.config.inspectorX = Math.round(x);
          this.config.inspectorY = Math.round(y);
          this.config.altClickRead = true;
          saveConfig(this.config);
          this.log(`[定位字幕框] 已记录检查器坐标 (${this.config.inspectorX}, ${this.config.inspectorY})`);
          this._syncUiState(
            this.isPlaying ? "朗读中" : this.config.enabled ? "监听中" : "已暂停",
            this.isPlaying ? "playing" : this.config.enabled ? "idle" : "paused",
            `✅ 已定位字幕框 (${this.config.inspectorX}, ${this.config.inspectorY})，现在按住 Alt 点字幕格即可自动读`
          );
        }
        break;
      }

      case "alt_click_hint": {
        if (typeof msg.message === "string" && msg.message.trim()) {
          this._syncUiState(null, null, msg.message.trim());
        }
        break;
      }

      case "playback_ended": {
        if (msg.id === this.currentRequestId) {
          this.isPlaying = false;
          this._syncUiState(
            this.config.enabled ? "监听中" : "已暂停",
            this.config.enabled ? "idle" : "paused",
            "朗读完成 · Alt+R 秒播重听 · Alt+[/] 上下句"
          );
        }
        break;
      }

      case "playback_error": {
        if (msg.id === this.currentRequestId) {
          this.isPlaying = false;
          this.log(`[播放失败] ${msg.error || "未知错误"}`);
          this._syncUiState("播放失败", "error", `音频播放失败: ${msg.error || "未知错误"}`);
        }
        break;
      }

      case "window_closed": {
        this.shutdown(0);
        break;
      }

      default:
        break;
    }
  }

  _handleLoadSrt(filePath) {
    if (typeof filePath !== "string" || !filePath.trim()) return;
    if (!fs.existsSync(filePath)) {
      this._syncUiState(null, null, `找不到文件: ${filePath}`);
      return;
    }

    try {
      const info = this.preloader.loadAndStart(filePath, this.config);
      this.config.lastSrtDir = path.dirname(filePath);
      saveConfig(this.config);
      this._syncUiState(
        this.isPlaying ? "朗读中" : this.config.enabled ? "监听中" : "已暂停",
        this.isPlaying ? "playing" : this.config.enabled ? "idle" : "paused",
        `已载入 ${info.fileName}（${info.totalCues} 条字幕），后台预加载中，随时可边校对边秒播`
      );
    } catch (err) {
      const reason = err?.message || String(err);
      this.log(`[SRT 加载失败] ${reason}`);
      this._syncUiState("导入失败", "error", `SRT 导入失败: ${reason}`);
    }
  }

  _stepSrt(delta) {
    const stepped = this.preloader.step(delta);
    if (!stepped) {
      this._syncUiState(null, null, "尚未导入 SRT，点击“📂 预加载SRT”或直接拖入 .srt 文件");
      return;
    }
    this._speak(stepped.entry.text, {
      source: `SRT #${stepped.index + 1}/${stepped.total}`,
      truncated: false,
      skipFocus: true,
    });
  }

  _stopCurrent(detailText) {
    this.currentRequestId++;
    if (this.activeAbort) {
      this.activeAbort.abort();
      this.activeAbort = null;
    }
    this.preloader.setForegroundBusy(false);
    this.isPlaying = false;
    this._sendBridge({ cmd: "stop" });
    this._syncUiState(
      this.config.enabled ? "监听中" : "已暂停",
      this.config.enabled ? "idle" : "paused",
      detailText
    );
  }

  async _speak(text, { source, truncated, skipFocus = false }) {
    const reqId = ++this.currentRequestId;
    if (this.activeAbort) {
      this.activeAbort.abort();
    }
    const abortCtrl = new AbortController();
    this.activeAbort = abortCtrl;
    this.isPlaying = false;
    this.lastSpokenText = text;

    // 自动定位 SRT 游标，并把后台预加载队列动态重排到当前句之后！
    if (!skipFocus) {
      this.preloader.focusText(text);
    }

    const audioAlreadyCached = this.tts.hasCache({
      text,
      voice: this.config.voice,
      rate: this.config.rate,
      engine: this.config.engine,
    });

    this._sendBridge({ cmd: "stop" });

    if (!audioAlreadyCached) {
      this.preloader.setForegroundBusy(true);
      this._syncUiState(
        "合成中...",
        "loading",
        truncated
          ? "文本较长已按句尾自动截断，正在合成语音..."
          : `正在使用 ${getVoiceLabel(this.config.voice)} 合成语音...`,
        true
      );
    } else {
      // 已命中缓存：直接更新文字并准备 0ms 秒播，无需显示等待状态
      this._syncUiState("秒播中", "playing", "⚡ 命中预加载缓存", true);
    }

    this.log(`[${source}] ${redactForLog(text)}`);

    // 与语音合成并行启动中文翻译（命中缓存时 0ms 秒出）
    if (this.config.translateToZh) {
      if (!this.translator.hasCache(text)) {
        this._sendBridge({ cmd: "translation", text: "正在翻译中文...", meta: "翻译中" });
      }
      this._translateAndPush(text, reqId, abortCtrl.signal);
    } else {
      this._sendBridge({ cmd: "translation", text: "", meta: "已关闭" });
    }

    const t0 = Date.now();
    try {
      const result = await this.tts.synthesize({
        text,
        voice: this.config.voice,
        rate: this.config.rate,
        engine: this.config.engine,
        channel: "foreground",
        signal: abortCtrl.signal,
      });

      if (reqId !== this.currentRequestId || abortCtrl.signal.aborted) {
        return;
      }

      const elapsedMs = Date.now() - t0;
      this.isPlaying = true;
      const engineTag =
        result.engine === "edge"
          ? `Edge ${getVoiceLabel(this.config.voice)}`
          : "Google 缅甸语备用引擎";
      const cacheTag = result.fromCache ? " · ⚡秒播缓存" : ` · ${elapsedMs}ms`;
      const fallbackTag = result.fallbackReason ? "（主引擎暂不可用已自动切换）" : "";

      this._syncUiState("朗读中", "playing", `${engineTag}${cacheTag}${fallbackTag}`);
      this._sendBridge({
        cmd: "play",
        id: reqId,
        filePath: result.filePath,
        volume: this.config.volume,
      });
    } catch (err) {
      if (reqId !== this.currentRequestId || err?.name === "AbortError") {
        return;
      }
      this.isPlaying = false;
      const reason = err?.message || String(err);
      this.log(`[合成失败] ${reason}`);
      this._syncUiState("合成失败", "error", `语音合成失败（请检查网络）: ${reason}`);
    } finally {
      this.preloader.setForegroundBusy(false);
      if (this.activeAbort === abortCtrl) {
        this.activeAbort = null;
      }
    }
  }

  async _translateAndPush(text, reqId, signal) {
    try {
      const res = await this.translator.translateToZh({
        text,
        engine: "auto",
        allowFallback: this.config.allowPublicTranslationFallback,
        signal,
      });
      if (reqId !== this.currentRequestId || signal?.aborted) {
        return;
      }
      this.lastTranslationText = res.translatedText;
      const meta =
        (res.engine === "mymemory" ? "MyMemory 译" : "Google 译") +
        (res.fromCache ? " · ⚡缓存" : "");
      this.log(`[中文译文] ${redactForLog(res.translatedText)}`);
      this._sendBridge({
        cmd: "translation",
        text: res.translatedText,
        meta,
      });
    } catch (err) {
      if (reqId !== this.currentRequestId || err?.name === "AbortError" || signal?.aborted) {
        return;
      }
      const reason = err?.message || String(err);
      this.log(`[翻译失败] ${reason}`);
      this._sendBridge({
        cmd: "translation",
        text: `（翻译暂不可用：${reason}）`,
        meta: "失败",
      });
    }
  }

  shutdown(exitCode = 0) {
    if (this.shuttingDown) return;
    this.shuttingDown = true;

    if (this._warmupTimer) {
      clearInterval(this._warmupTimer);
      this._warmupTimer = null;
    }
    this.preloader.stop(false);
    if (this.activeAbort) {
      this.activeAbort.abort();
    }
    this.translator.flushCache();
    this.tts.close();

    if (this.bridge && !this.bridge.killed) {
      this._sendBridge({ cmd: "quit" });
      setTimeout(() => {
        try {
          if (this.bridge && !this.bridge.killed) {
            this.bridge.kill();
          }
        } catch {
          // ignore
        }
        process.exit(exitCode);
      }, 250);
    } else {
      process.exit(exitCode);
    }
  }

  log(msg) {
    const now = new Date();
    const ts = now.toTimeString().slice(0, 8);
    console.log(`[${ts}] ${msg}`);
  }
}

const app = new AppController();
app.start();
