import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ensureSafeCacheDir, resolveCacheDir } from "./config.mjs";
import { looksLikeSensitiveSecret } from "./text-utils.mjs";

const GOOGLE_TRANSLATE_TIMEOUT_MS = 8000;
const MYMEMORY_TRANSLATE_TIMEOUT_MS = 8000;
const MAX_TRANSLATE_RESPONSE_BYTES = 1024 * 1024; // 1 MB JSON 响应安全上限

/**
 * 解析 Google Translate `translate_a/single` 返回结构
 * @param {unknown} payload
 * @returns {string}
 */
export function parseGoogleTranslatePayload(payload) {
  if (!Array.isArray(payload) || !Array.isArray(payload[0])) {
    return "";
  }
  const parts = [];
  for (const segment of payload[0]) {
    if (Array.isArray(segment) && typeof segment[0] === "string") {
      parts.push(segment[0]);
    }
  }
  return parts.join("").trim();
}

/**
 * 解析 MyMemory 免费翻译接口返回结构
 * @param {unknown} payload
 * @returns {string}
 */
export function parseMyMemoryPayload(payload) {
  if (!payload || typeof payload !== "object") {
    return "";
  }
  const text = payload.responseData?.translatedText;
  return typeof text === "string" ? text.trim() : "";
}

export class TranslatorManager {
  constructor(options = {}) {
    this.maxCacheItems = options.maxCacheItems ?? 1000;
    const baseDir = ensureSafeCacheDir(resolveCacheDir());
    this.cacheFile = options.cacheFile ?? path.join(baseDir, "translations.json");
    this._cache = new Map();
    this._inFlight = new Map();
    this._saveTimer = null;
    this._dirty = false;
    this._loadDiskCache();
  }

  /**
   * 判断某句文本是否已有本地译文缓存
   * @param {string} text
   * @returns {boolean}
   */
  hasCache(text) {
    const cleaned = (text || "").trim();
    return Boolean(cleaned && this._cache.has(cleaned));
  }

  /**
   * 缅甸语 -> 简体中文（[DEC-01 方案B] 主：Google Translate；备：MyMemory 自动降级；内建敏感凭据纵深拦截）
   * @param {{ text: string, engine?: "auto"|"google"|"mymemory", allowFallback?: boolean, signal?: AbortSignal }} params
   * @returns {Promise<{ translatedText: string, engine: "google"|"mymemory", fromCache: boolean }>}
   */
  async translateToZh({ text, engine = "auto", allowFallback = true, signal }) {
    this._checkAborted(signal);
    const cleaned = (text || "").trim();
    if (!cleaned) {
      return { translatedText: "", engine: "google", fromCache: true };
    }

    // 纵深防御：即使从手动框或 SRT 导入触发，检测到疑似密码/API Key/私钥/URL 也拒绝向外部翻译服务发送
    if (looksLikeSensitiveSecret(cleaned)) {
      throw new Error("安全拦截：检测到疑似密钥或口令，已阻止向外部翻译接口发送");
    }

    const cached = this._getCache(cleaned);
    if (cached && (engine === "auto" || cached.engine === engine)) {
      return { ...cached, fromCache: true };
    }

    // 同句正在后台翻译时直接复用在途 Promise，避免重复请求
    const flightKey = `${engine}|${allowFallback ? "fb1" : "fb0"}|${cleaned}`;
    if (this._inFlight.has(flightKey)) {
      return await this._awaitWithAbort(this._inFlight.get(flightKey), signal);
    }

    const taskPromise = (async () => {
      if (engine === "mymemory") {
        const translatedText = await this._translateMyMemory(cleaned, signal);
        this._setCache(cleaned, { translatedText, engine: "mymemory" });
        return { translatedText, engine: "mymemory", fromCache: false };
      }

      // 主引擎：Google Translate
      try {
        const translatedText = await this._translateGoogle(cleaned, signal);
        this._setCache(cleaned, { translatedText, engine: "google" });
        return { translatedText, engine: "google", fromCache: false };
      } catch (googleErr) {
        if (this._isAbortError(googleErr) || signal?.aborted) {
          throw this._abortError();
        }
        if (engine === "google" || !allowFallback) {
          throw googleErr;
        }

        // [DEC-01 方案B] 自动降级：MyMemory 公共翻译接口
        try {
          const translatedText = await this._translateMyMemory(cleaned, signal);
          this._setCache(cleaned, { translatedText, engine: "mymemory" });
          return { translatedText, engine: "mymemory", fromCache: false };
        } catch (mmErr) {
          if (this._isAbortError(mmErr) || signal?.aborted) {
            throw this._abortError();
          }
          throw new Error(
            `Google 翻译失败 (${googleErr?.message || googleErr})；备用翻译也失败 (${mmErr?.message || mmErr})`
          );
        }
      }
    })();

    this._inFlight.set(flightKey, taskPromise);
    try {
      return await taskPromise;
    } finally {
      if (this._inFlight.get(flightKey) === taskPromise) {
        this._inFlight.delete(flightKey);
      }
    }
  }

  async _translateGoogle(text, signal) {
    const url = new URL("https://translate.googleapis.com/translate_a/single");
    url.searchParams.set("client", "gtx");
    url.searchParams.set("sl", "my");
    url.searchParams.set("tl", "zh-CN");
    url.searchParams.set("dt", "t");
    url.searchParams.set("q", text);

    const res = await this._fetchWithTimeout(
      url,
      {
        method: "GET",
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        },
      },
      GOOGLE_TRANSLATE_TIMEOUT_MS,
      signal
    );

    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const data = await this._readBoundedJson(res);
    const translated = parseGoogleTranslatePayload(data);
    if (!translated) {
      throw new Error("返回空译文");
    }
    return translated;
  }

  async _translateMyMemory(text, signal) {
    const url = new URL("https://api.mymemory.translated.net/get");
    url.searchParams.set("q", text.slice(0, 480));
    url.searchParams.set("langpair", "my|zh-CN");

    const res = await this._fetchWithTimeout(
      url,
      {
        method: "GET",
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        },
      },
      MYMEMORY_TRANSLATE_TIMEOUT_MS,
      signal
    );

    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const data = await this._readBoundedJson(res);
    const translated = parseMyMemoryPayload(data);
    if (!translated) {
      throw new Error("备用翻译返回空译文");
    }
    return translated;
  }

  async _fetchWithTimeout(url, init, timeoutMs, signal) {
    this._checkAborted(signal);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const onAbort = () => ctrl.abort();
    signal?.addEventListener("abort", onAbort, { once: true });

    try {
      return await fetch(url, { ...init, signal: ctrl.signal });
    } catch (err) {
      if (signal?.aborted) {
        throw this._abortError();
      }
      throw err;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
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

  _getCache(key) {
    if (!this._cache.has(key)) return null;
    const val = this._cache.get(key);
    this._cache.delete(key);
    this._cache.set(key, val);
    return val;
  }

  _setCache(key, value) {
    if (this._cache.has(key)) {
      this._cache.delete(key);
    }
    this._cache.set(key, value);
    while (this._cache.size > this.maxCacheItems) {
      const oldestKey = this._cache.keys().next().value;
      this._cache.delete(oldestKey);
    }
    this._scheduleSave();
  }

  async _readBoundedJson(res) {
    const declared = Number(res.headers.get("content-length") || 0);
    if (declared > MAX_TRANSLATE_RESPONSE_BYTES) {
      throw new Error("翻译接口响应体积超出安全上限");
    }
    const raw = await res.text();
    if (Buffer.byteLength(raw, "utf8") > MAX_TRANSLATE_RESPONSE_BYTES) {
      throw new Error("翻译接口响应体积超出安全上限");
    }
    return JSON.parse(raw);
  }

  _loadDiskCache() {
    try {
      if (!fs.existsSync(this.cacheFile)) return;
      const st = fs.lstatSync(this.cacheFile);
      if (st.isSymbolicLink() || !st.isFile() || st.size > 5 * 1024 * 1024) return;
      const raw = fs.readFileSync(this.cacheFile, "utf8");
      const entries = JSON.parse(raw);
      if (Array.isArray(entries)) {
        for (const item of entries.slice(-this.maxCacheItems)) {
          if (
            Array.isArray(item) &&
            typeof item[0] === "string" &&
            item[1] &&
            typeof item[1].translatedText === "string"
          ) {
            this._cache.set(item[0], {
              translatedText: item[1].translatedText,
              engine: item[1].engine === "mymemory" ? "mymemory" : "google",
            });
          }
        }
      }
    } catch {
      // 忽略损坏缓存
    }
  }

  _scheduleSave() {
    this._dirty = true;
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      this.flushCache();
    }, 1500);
    this._saveTimer.unref?.();
  }

  flushCache() {
    if (!this._dirty) return;
    this._dirty = false;
    try {
      ensureSafeCacheDir(path.dirname(this.cacheFile));
      if (fs.existsSync(this.cacheFile) && fs.lstatSync(this.cacheFile).isSymbolicLink()) {
        return;
      }
      const nonce = crypto.randomBytes(6).toString("hex");
      const tmpPath = `${this.cacheFile}.${process.pid}.${nonce}.tmp`;
      const data = JSON.stringify(Array.from(this._cache.entries()));
      fs.writeFileSync(tmpPath, data, { encoding: "utf8", flag: "wx", mode: 0o600 });
      fs.renameSync(tmpPath, this.cacheFile);
    } catch {
      // ignore disk write failure
    }
  }

  _checkAborted(signal) {
    if (signal?.aborted) {
      throw this._abortError();
    }
  }

  _abortError() {
    const err = new Error("Translation aborted");
    err.name = "AbortError";
    return err;
  }

  _isAbortError(err) {
    return err && err.name === "AbortError";
  }
}
