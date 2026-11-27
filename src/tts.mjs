import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";
import { ensureSafeCacheDir, resolveCacheDir } from "./config.mjs";
import { escapeXml, splitForGoogleTts } from "./text-utils.mjs";

const EDGE_SYNTH_TIMEOUT_MS = 12000;
const GOOGLE_FETCH_TIMEOUT_MS = 10000;
const MAX_AUDIO_STREAM_BYTES = 15 * 1024 * 1024; // 15 MB 单句音频安全上限

export class TtsManager {
  constructor(options = {}) {
    this.maxCacheItems = options.maxCacheItems ?? 500;
    this.cacheDir = ensureSafeCacheDir(options.cacheDir ?? resolveCacheDir());
    // 按通道隔离 Edge WebSocket 连接（foreground 专供实时 Ctrl+C，worker-* 专供后台 SRT 预加载）
    this._edgeChannels = new Map();
    this._inFlight = new Map();
    this._warmupPromise = null;
    this.pruneCache();
  }

  /**
   * 后台预热前台 Edge WebSocket 长连接，消除首次 Ctrl+C 的 TLS/WS 冷握手延迟
   * @param {string} voice
   */
  warmup(voice) {
    if (!voice) return Promise.resolve(false);
    const task = this._getEdgeClient("foreground", voice)
      .then(() => true)
      .catch(() => false);
    this._warmupPromise = task;
    return task;
  }

  /**
   * 检查指定句子的语音是否已在本地缓存中（可直接 0ms 秒播）
   */
  hasCache({ text, voice, rate, engine = "auto" }) {
    const preferredEngine = engine === "google" ? "google" : "edge";
    const key = this._cacheKey(preferredEngine, voice, rate, text);
    const targetPath = path.join(this.cacheDir, `${key}.mp3`);
    return this._isValidAudioFile(targetPath);
  }

  /**
   * 合成缅甸语语音为本地 MP3（带持久化磁盘缓存、在途去重、通道隔离、取消保护、双引擎降级）
   * @param {{ text: string, voice: string, rate: string, engine?: "auto"|"edge"|"google", channel?: string, signal?: AbortSignal }} params
   * @returns {Promise<{ filePath: string, engine: "edge"|"google", fromCache: boolean, fallbackReason?: string }>}
   */
  async synthesize({ text, voice, rate, engine = "auto", channel = "foreground", signal }) {
    this._checkAborted(signal);

    const preferredEngine = engine === "google" ? "google" : "edge";
    const preferredKey = this._cacheKey(preferredEngine, voice, rate, text);
    const preferredPath = path.join(this.cacheDir, `${preferredKey}.mp3`);

    if (this._isValidAudioFile(preferredPath)) {
      this._touchFile(preferredPath);
      return { filePath: preferredPath, engine: preferredEngine, fromCache: true };
    }

    // 如果后台预加载恰好正在合成同一句，直接复用在途 Promise 避免重复请求
    const flightKey = `${engine}|${voice}|${rate}|${text}`;
    if (this._inFlight.has(flightKey)) {
      return await this._awaitWithAbort(this._inFlight.get(flightKey), signal);
    }

    const workPromise = (async () => {
      if (engine === "google") {
        const buf = await this._synthesizeGoogle(text, signal);
        this._writeCacheAtomic(preferredPath, buf);
        this.pruneCache();
        return { filePath: preferredPath, engine: "google", fromCache: false };
      }

      // 主引擎：Microsoft Edge Neural TTS
      try {
        const buf = await this._synthesizeEdge(text, voice, rate, channel, signal);
        this._writeCacheAtomic(preferredPath, buf);
        this.pruneCache();
        return { filePath: preferredPath, engine: "edge", fromCache: false };
      } catch (edgeErr) {
        if (this._isAbortError(edgeErr) || signal?.aborted) {
          throw this._abortError();
        }

        if (engine === "edge") {
          throw edgeErr;
        }

        // 自动降级到 Google Translate 缅甸语 TTS
        const fallbackKey = this._cacheKey("google", "my", "+0%", text);
        const fallbackPath = path.join(this.cacheDir, `${fallbackKey}.mp3`);
        if (this._isValidAudioFile(fallbackPath)) {
          this._touchFile(fallbackPath);
          return {
            filePath: fallbackPath,
            engine: "google",
            fromCache: true,
            fallbackReason: edgeErr?.message || String(edgeErr),
          };
        }

        try {
          const buf = await this._synthesizeGoogle(text, signal);
          this._writeCacheAtomic(fallbackPath, buf);
          this.pruneCache();
          return {
            filePath: fallbackPath,
            engine: "google",
            fromCache: false,
            fallbackReason: edgeErr?.message || String(edgeErr),
          };
        } catch (googleErr) {
          if (this._isAbortError(googleErr) || signal?.aborted) {
            throw this._abortError();
          }
          throw new Error(
            `Edge 语音失败 (${edgeErr?.message || edgeErr})；备用 Google 语音也失败 (${googleErr?.message || googleErr})`
          );
        }
      }
    })();

    this._inFlight.set(flightKey, workPromise);
    try {
      return await workPromise;
    } finally {
      if (this._inFlight.get(flightKey) === workPromise) {
        this._inFlight.delete(flightKey);
      }
    }
  }

  /**
   * 微软 Edge Neural 语音合成（按通道独立连接管理与断线重连）
   */
  async _synthesizeEdge(text, voice, rate, channel, signal) {
    this._checkAborted(signal);

    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      this._checkAborted(signal);
      try {
        const client = await this._getEdgeClient(channel, voice);
        this._checkAborted(signal);

        const safeText = escapeXml(text);
        const { audioStream } = client.toStream(safeText, { rate });
        const buffer = await this._collectStream(audioStream, EDGE_SYNTH_TIMEOUT_MS, signal);

        if (!buffer || buffer.length < 128) {
          throw new Error("Edge TTS 返回空音频数据");
        }
        return buffer;
      } catch (err) {
        if (this._isAbortError(err) || signal?.aborted) {
          throw this._abortError();
        }
        lastError = err;
        this._resetEdgeChannel(channel);
      }
    }
    throw lastError || new Error("Edge TTS 合成失败");
  }

  async _getEdgeClient(channel, voice) {
    let slot = this._edgeChannels.get(channel);
    if (!slot) {
      slot = {
        client: new MsEdgeTTS({
          connectionTimeoutMs: 10000,
          synthesisTimeoutMs: EDGE_SYNTH_TIMEOUT_MS,
        }),
        voice: null,
        initPromise: null,
      };
      this._edgeChannels.set(channel, slot);
    }

    if (slot.voice === voice && !slot.initPromise) {
      return slot.client;
    }

    // 防止同通道并发 setMetadata 互相打架
    if (slot.initPromise && slot.voice === voice) {
      await slot.initPromise;
      return slot.client;
    }

    slot.voice = voice;
    const init = slot.client
      .setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3)
      .catch((err) => {
        this._resetEdgeChannel(channel);
        throw err;
      })
      .finally(() => {
        if (slot.initPromise === init) {
          slot.initPromise = null;
        }
      });

    slot.initPromise = init;
    await init;
    return slot.client;
  }

  _resetEdgeChannel(channel) {
    const slot = this._edgeChannels.get(channel);
    if (slot?.client) {
      try {
        slot.client.close();
      } catch {
        // ignore
      }
    }
    this._edgeChannels.delete(channel);
  }

  /**
   * 备用引擎：Google Translate 缅甸语 TTS（支持自动长句切分拼接）
   */
  async _synthesizeGoogle(text, signal) {
    const chunks = splitForGoogleTts(text, 150);
    if (chunks.length === 0) {
      throw new Error("无可合成文本");
    }

    const buffers = [];
    let totalBytes = 0;
    for (const chunk of chunks) {
      this._checkAborted(signal);

      const url = new URL("https://translate.google.com/translate_tts");
      url.searchParams.set("ie", "UTF-8");
      url.searchParams.set("tl", "my");
      url.searchParams.set("client", "tw-ob");
      url.searchParams.set("q", chunk);

      const timeoutCtrl = new AbortController();
      const timer = setTimeout(() => timeoutCtrl.abort(), GOOGLE_FETCH_TIMEOUT_MS);
      const onExternalAbort = () => timeoutCtrl.abort();
      signal?.addEventListener("abort", onExternalAbort, { once: true });

      try {
        const res = await fetch(url, {
          signal: timeoutCtrl.signal,
          headers: {
            "User-Agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            Referer: "https://translate.google.com/",
          },
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const declaredLen = Number(res.headers.get("content-length") || 0);
        if (declaredLen > MAX_AUDIO_STREAM_BYTES) {
          throw new Error("Google TTS 响应体积超出安全上限");
        }
        const arrBuf = await res.arrayBuffer();
        const buf = Buffer.from(arrBuf);
        totalBytes += buf.length;
        if (totalBytes > MAX_AUDIO_STREAM_BYTES) {
          throw new Error("Google TTS 累计音频超出安全上限");
        }
        if (buf.length < 128) {
          throw new Error("Google TTS 返回空音频");
        }
        buffers.push(buf);
      } catch (err) {
        if (signal?.aborted) {
          throw this._abortError();
        }
        throw err;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onExternalAbort);
      }
    }

    return Buffer.concat(buffers);
  }

  _collectStream(stream, timeoutMs, signal) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let totalBytes = 0;
      let settled = false;

      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      };

      const fail = (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        try {
          stream.destroy();
        } catch {
          // ignore
        }
        reject(err);
      };

      const onAbort = () => fail(this._abortError());
      signal?.addEventListener("abort", onAbort, { once: true });

      const timer = setTimeout(() => {
        fail(new Error(`Edge TTS 合成超时 (${timeoutMs}ms)`));
      }, timeoutMs);

      stream.on("data", (chunk) => {
        if (settled) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buf.length;
        if (totalBytes > MAX_AUDIO_STREAM_BYTES) {
          fail(new Error("Edge TTS 音频流超出 15MB 安全上限"));
          return;
        }
        chunks.push(buf);
      });

      stream.once("error", (err) => fail(err));

      stream.once("end", () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(Buffer.concat(chunks));
      });

      stream.once("close", () => {
        if (!settled) {
          if (chunks.length > 0) {
            settled = true;
            cleanup();
            resolve(Buffer.concat(chunks));
          } else {
            fail(new Error("音频流异常关闭"));
          }
        }
      });
    });
  }

  _awaitWithAbort(promise, signal) {
    if (!signal) return promise;
    if (signal.aborted) return Promise.reject(this._abortError());
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(this._abortError());
      signal.addEventListener("abort", onAbort, { once: true });
      promise.then(
        (val) => {
          signal.removeEventListener("abort", onAbort);
          resolve(val);
        },
        (err) => {
          signal.removeEventListener("abort", onAbort);
          reject(err);
        }
      );
    });
  }

  _cacheKey(engine, voice, rate, text) {
    return crypto
      .createHash("sha256")
      .update(`${engine}|${voice}|${rate}|${text}`)
      .digest("hex")
      .slice(0, 20);
  }

  _isValidAudioFile(filePath) {
    try {
      const stat = fs.lstatSync(filePath);
      return !stat.isSymbolicLink() && stat.isFile() && stat.size >= 128;
    } catch {
      return false;
    }
  }

  _touchFile(filePath) {
    try {
      const stat = fs.lstatSync(filePath);
      if (stat.isSymbolicLink()) return;
      const now = new Date();
      fs.utimesSync(filePath, now, now);
    } catch {
      // ignore
    }
  }

  _writeCacheAtomic(targetPath, buffer) {
    ensureSafeCacheDir(this.cacheDir);
    const nonce = crypto.randomBytes(6).toString("hex");
    const tmpPath = `${targetPath}.${process.pid}.${nonce}.tmp`;
    fs.writeFileSync(tmpPath, buffer, { flag: "wx", mode: 0o600 });
    try {
      if (fs.existsSync(targetPath) && fs.lstatSync(targetPath).isSymbolicLink()) {
        fs.rmSync(tmpPath, { force: true });
        throw new Error("检测到目标缓存文件为符号链接，已拒绝覆盖");
      }
      fs.renameSync(tmpPath, targetPath);
    } catch (err) {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // ignore
      }
      if (!this._isValidAudioFile(targetPath)) {
        if (err?.message?.includes("符号链接")) throw err;
        fs.writeFileSync(targetPath, buffer, { mode: 0o600 });
      }
    }
  }

  pruneCache() {
    try {
      const entries = fs
        .readdirSync(this.cacheDir)
        .filter((name) => /^[0-9a-f]{20}\.mp3$/.test(name))
        .map((name) => {
          const fullPath = path.join(this.cacheDir, name);
          try {
            const stat = fs.lstatSync(fullPath);
            if (stat.isSymbolicLink() || !stat.isFile()) return null;
            return { fullPath, mtimeMs: stat.mtimeMs };
          } catch {
            return null;
          }
        })
        .filter(Boolean)
        .sort((a, b) => b.mtimeMs - a.mtimeMs);

      for (const stale of entries.slice(this.maxCacheItems)) {
        try {
          fs.rmSync(stale.fullPath, { force: true });
        } catch {
          // 正在播放时跳过
        }
      }
    } catch {
      // ignore
    }
  }

  close() {
    for (const channel of Array.from(this._edgeChannels.keys())) {
      this._resetEdgeChannel(channel);
    }
  }

  _checkAborted(signal) {
    if (signal?.aborted) {
      throw this._abortError();
    }
  }

  _abortError() {
    const err = new Error("Synthesis aborted");
    err.name = "AbortError";
    return err;
  }

  _isAbortError(err) {
    return err && err.name === "AbortError";
  }
}
