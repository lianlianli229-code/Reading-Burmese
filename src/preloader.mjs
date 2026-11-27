import path from "node:path";
import { loadSrtFile } from "./srt-parser.mjs";

const PRELOAD_CONCURRENCY = 2;

export class SrtPreloader {
  constructor({ tts, translator, onProgress, onLog }) {
    this.tts = tts;
    this.translator = translator;
    this.onProgress = onProgress || (() => {});
    this.onLog = onLog || (() => {});

    this.filePath = "";
    this.fileName = "";
    this.entries = []; // 完整顺序条目（用于 ◀/▶ 上下句翻页与进度定位）
    this.uniqueTexts = []; // 去重后的待缓存文本（按首次出现顺序）
    this.currentIndex = -1;

    this._runToken = 0;
    this._abortCtrl = null;
    this._running = false;
    this._foregroundBusy = false;
    this._resumeWaiters = [];

    this._doneSet = new Set();
    this._failedSet = new Set();
    this._inProgressSet = new Set();
    this._focusUniqueIdx = 0;
  }

  get hasEntries() {
    return this.entries.length > 0;
  }

  get isRunning() {
    return this._running;
  }

  /**
   * 当用户在达芬奇里实时 Ctrl+C 且未命中缓存时，后台预加载短暂让道，保证前台零竞争
   */
  setForegroundBusy(busy) {
    this._foregroundBusy = Boolean(busy);
    if (!this._foregroundBusy && this._resumeWaiters.length > 0) {
      const waiters = this._resumeWaiters.splice(0);
      for (const resolve of waiters) resolve();
    }
  }

  /**
   * 导入并立即开始后台预加载整个 SRT / TXT 文件
   */
  loadAndStart(filePath, config) {
    this.stop();

    const entries = loadSrtFile(filePath, { onlyMyanmar: config.onlyMyanmar });
    if (entries.length === 0) {
      throw new Error("未在该文件中解析到有效的字幕内容");
    }

    this.filePath = filePath;
    this.fileName = path.basename(filePath);
    this.entries = entries;
    this.currentIndex = -1;

    // 保留顺序去重
    const seen = new Set();
    this.uniqueTexts = [];
    for (const item of entries) {
      if (!seen.has(item.text)) {
        seen.add(item.text);
        this.uniqueTexts.push(item.text);
      }
    }

    // 确保磁盘缓存上限足以容纳整本 SRT，同时受安全上限 2000 条约束
    const desiredMax = Math.min(2000, this.uniqueTexts.length + 50);
    if (this.tts.maxCacheItems < desiredMax) {
      this.tts.maxCacheItems = desiredMax;
    }

    this._focusUniqueIdx = 0;
    this.onLog(
      `[SRT 预加载] 已加载 ${this.fileName}：共 ${entries.length} 条字幕（去重 ${this.uniqueTexts.length} 句），开始后台预热...`
    );

    this.restart(config);
    return {
      fileName: this.fileName,
      totalCues: entries.length,
      uniqueCount: this.uniqueTexts.length,
    };
  }

  /**
   * 切换语音/语速/翻译开关后，用最新配置重新在后台预热已加载的 SRT
   */
  restart(config) {
    if (this.uniqueTexts.length === 0) return;

    this.stop(false);

    const token = ++this._runToken;
    const abortCtrl = new AbortController();
    this._abortCtrl = abortCtrl;
    this._running = true;

    this._doneSet.clear();
    this._failedSet.clear();
    this._inProgressSet.clear();

    // 先快速扫描硬盘里已经缓存过的条目，直接计入已完成
    for (const text of this.uniqueTexts) {
      const audioCached = this.tts.hasCache({
        text,
        voice: config.voice,
        rate: config.rate,
        engine: config.engine,
      });
      const transCached = !config.translateToZh || this.translator.hasCache(text);
      if (audioCached && transCached) {
        this._doneSet.add(text);
      }
    }

    this._emitProgress();

    if (this._doneSet.size >= this.uniqueTexts.length) {
      this._running = false;
      this.onLog(`[SRT 预加载] ${this.fileName} 全部 ${this.uniqueTexts.length} 句均已命中本地缓存！`);
      this._emitProgress();
      return;
    }

    const workers = [];
    for (let i = 0; i < PRELOAD_CONCURRENCY; i++) {
      workers.push(this._runWorker(i, token, config, abortCtrl.signal));
    }

    Promise.all(workers).then(() => {
      if (token !== this._runToken) return;
      this._running = false;
      this.translator.flushCache();
      this.onLog(
        `[SRT 预加载完成] ${this.fileName}: 成功 ${this._doneSet.size}/${this.uniqueTexts.length}` +
          (this._failedSet.size > 0 ? `，失败 ${this._failedSet.size}` : "")
      );
      this._emitProgress();
    });
  }

  /**
   * 根据用户当前复制/试听的字幕文本，同步游标并优先预加载其后的句子
   */
  focusText(text) {
    if (!text || this.entries.length === 0) return null;

    // 优先从当前游标附近往后找，兼容同一句在片中多次出现
    let matchedCueIdx = -1;
    const startSearch = Math.max(0, this.currentIndex);
    for (let i = startSearch; i < this.entries.length; i++) {
      if (this.entries[i].text === text) {
        matchedCueIdx = i;
        break;
      }
    }
    if (matchedCueIdx === -1) {
      matchedCueIdx = this.entries.findIndex((e) => e.text === text);
    }

    if (matchedCueIdx >= 0) {
      this.currentIndex = matchedCueIdx;
      const uIdx = this.uniqueTexts.indexOf(text);
      if (uIdx >= 0) {
        this._focusUniqueIdx = uIdx;
      }
      this._emitProgress();
      return {
        index: matchedCueIdx,
        total: this.entries.length,
        entry: this.entries[matchedCueIdx],
      };
    }
    return null;
  }

  /**
   * 上一句 (-1) / 下一句 (+1) 快速步进
   */
  step(delta) {
    if (this.entries.length === 0) return null;
    let nextIdx;
    if (this.currentIndex < 0) {
      nextIdx = delta >= 0 ? 0 : this.entries.length - 1;
    } else {
      nextIdx = Math.max(0, Math.min(this.entries.length - 1, this.currentIndex + delta));
    }
    this.currentIndex = nextIdx;
    const entry = this.entries[nextIdx];
    const uIdx = this.uniqueTexts.indexOf(entry.text);
    if (uIdx >= 0) {
      this._focusUniqueIdx = uIdx;
    }
    this._emitProgress();
    return {
      index: nextIdx,
      total: this.entries.length,
      entry,
    };
  }

  stop(emit = true) {
    this._runToken++;
    if (this._abortCtrl) {
      this._abortCtrl.abort();
      this._abortCtrl = null;
    }
    this._running = false;
    this.setForegroundBusy(false);
    if (emit) {
      this._emitProgress();
    }
  }

  clear() {
    this.stop(false);
    this.filePath = "";
    this.fileName = "";
    this.entries = [];
    this.uniqueTexts = [];
    this.currentIndex = -1;
    this._doneSet.clear();
    this._failedSet.clear();
    this._inProgressSet.clear();
    this._emitProgress();
  }

  getStatus() {
    return {
      loaded: this.entries.length > 0,
      fileName: this.fileName,
      totalCues: this.entries.length,
      currentIndex: this.currentIndex,
      done: this._doneSet.size,
      failed: this._failedSet.size,
      total: this.uniqueTexts.length,
      running: this._running,
    };
  }

  _pickNextText() {
    const total = this.uniqueTexts.length;
    if (total === 0) return null;

    // 从用户当前校对的位置往后循环挑选下一句未缓存文本，实现“走到哪、后面早已备好”
    const start = Math.max(0, Math.min(total - 1, this._focusUniqueIdx));
    for (let offset = 0; offset < total; offset++) {
      const idx = (start + offset) % total;
      const text = this.uniqueTexts[idx];
      if (!this._doneSet.has(text) && !this._failedSet.has(text) && !this._inProgressSet.has(text)) {
        return text;
      }
    }
    return null;
  }

  async _waitIfForegroundBusy(signal) {
    while (this._foregroundBusy && !signal.aborted) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 150);
        this._resumeWaiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  async _runWorker(workerId, token, config, signal) {
    const channel = `preload-${workerId}`;

    while (token === this._runToken && !signal.aborted) {
      await this._waitIfForegroundBusy(signal);
      if (token !== this._runToken || signal.aborted) break;

      const text = this._pickNextText();
      if (!text) break;

      this._inProgressSet.add(text);
      try {
        const audioTask = this.tts.synthesize({
          text,
          voice: config.voice,
          rate: config.rate,
          engine: config.engine,
          channel,
          signal,
        });

        const transTask = config.translateToZh
          ? this.translator
              .translateToZh({
                text,
                engine: "auto",
                allowFallback: config.allowPublicTranslationFallback ?? true,
                signal,
              })
              .catch(() => null)
          : Promise.resolve(null);

        await Promise.all([audioTask, transTask]);

        if (token === this._runToken && !signal.aborted) {
          this._doneSet.add(text);
        }
      } catch (err) {
        if (err?.name === "AbortError" || signal.aborted || token !== this._runToken) {
          break;
        }
        this._failedSet.add(text);
        // 遇到错误稍微退避一下，避免触发上游限流
        await this._sleep(350, signal);
      } finally {
        this._inProgressSet.delete(text);
        if (token === this._runToken) {
          this._emitProgress();
        }
      }

      // 轻微节流保护（50ms），既快又稳不触发限流
      await this._sleep(50, signal);
    }
  }

  _sleep(ms, signal) {
    return new Promise((resolve) => {
      if (signal?.aborted) return resolve();
      const t = setTimeout(resolve, ms);
      signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(t);
          resolve();
        },
        { once: true }
      );
    });
  }

  _emitProgress() {
    this.onProgress(this.getStatus());
  }
}
