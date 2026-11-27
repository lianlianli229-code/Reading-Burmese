import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, "..");
export const CONFIG_PATH = path.join(PROJECT_ROOT, "config.json");

/**
 * 解析当前用户隔离的缓存目录（优先环境变量，其次 %LOCALAPPDATA%，避免多用户共享 %TEMP% 风险）
 */
export function resolveCacheDir() {
  const custom = process.env.DAVINCI_TTS_CACHE_DIR?.trim();
  if (custom) {
    return path.resolve(custom);
  }
  if (process.platform === "darwin") {
    const home = os.homedir();
    if (home) {
      return path.join(home, "Library", "Caches", "DaVinciMyanmarTTS");
    }
  }
  const localAppData = process.env.LOCALAPPDATA?.trim();
  if (localAppData) {
    return path.join(localAppData, "DaVinciMyanmarTTS", "cache");
  }
  return path.join(os.tmpdir(), "davinci-myanmar-tts-cache");
}

/**
 * 安全创建并校验缓存目录（拒绝符号链接/目录联接，防止本地符号链接劫持）
 */
export function ensureSafeCacheDir(dirPath) {
  try {
    fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
    const st = fs.lstatSync(dirPath);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new Error(`不安全的缓存目录（检测到符号链接或非目录）: ${dirPath}`);
    }
    return dirPath;
  } catch (err) {
    // 若未显式指定 DAVINCI_TTS_CACHE_DIR 且受限沙盒/CI 无法写入 LOCALAPPDATA，回退到受检临时目录
    if (!process.env.DAVINCI_TTS_CACHE_DIR && (err?.code === "EPERM" || err?.code === "EACCES")) {
      const fallback = path.join(os.tmpdir(), "davinci-myanmar-tts-cache");
      fs.mkdirSync(fallback, { recursive: true, mode: 0o700 });
      const st = fs.lstatSync(fallback);
      if (st.isSymbolicLink() || !st.isDirectory()) {
        throw new Error(`不安全的备用缓存目录: ${fallback}`);
      }
      return fallback;
    }
    throw err;
  }
}

export const VOICES = {
  female: {
    id: "my-MM-NilarNeural",
    label: "女声 (Nilar)",
    shortLabel: "女声",
  },
  male: {
    id: "my-MM-ThihaNeural",
    label: "男声 (Thiha)",
    shortLabel: "男声",
  },
};

export const VALID_VOICE_IDS = new Set(Object.values(VOICES).map((v) => v.id));

export const RATE_PRESETS = [
  { label: "0.75x", value: "-25%" },
  { label: "0.85x", value: "-15%" },
  { label: "1.0x", value: "+0%" },
  { label: "1.15x", value: "+15%" },
  { label: "1.3x", value: "+30%" },
];

export const VALID_RATES = new Set(RATE_PRESETS.map((r) => r.value));

export const DEFAULT_CONFIG = {
  voice: VOICES.female.id,
  rate: "+0%",
  volume: 100,
  enabled: true,
  onlyMyanmar: true,
  translateToZh: true,
  allowPublicTranslationFallback: true, // [DEC-01 方案B] 默认保留 MyMemory 自动兜底，配合凭据拦截
  altClickRead: true,
  inspectorX: null,
  inspectorY: null,
  topMost: true,
  engine: "auto", // "auto" | "edge" | "google"
  maxCacheItems: 500,
  lastSrtDir: "",
};

/**
 * 加载配置文件（缺失或损坏时自动回退默认配置）
 */
export function loadConfig() {
  try {
    if (!fs.existsSync(CONFIG_PATH)) {
      return { ...DEFAULT_CONFIG };
    }
    const st = fs.lstatSync(CONFIG_PATH);
    if (st.isSymbolicLink() || !st.isFile() || st.size > 256 * 1024) {
      return { ...DEFAULT_CONFIG };
    }
    const raw = fs.readFileSync(CONFIG_PATH, "utf8");
    const parsed = JSON.parse(raw);
    return sanitizeConfig(parsed);
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

/**
 * 校验并补全配置字段
 */
export function sanitizeConfig(input) {
  const merged = { ...DEFAULT_CONFIG, ...(input && typeof input === "object" ? input : {}) };

  if (!VALID_VOICE_IDS.has(merged.voice)) {
    merged.voice = DEFAULT_CONFIG.voice;
  }
  if (!VALID_RATES.has(merged.rate)) {
    merged.rate = DEFAULT_CONFIG.rate;
  }
  const vol = Number(merged.volume);
  merged.volume = Number.isFinite(vol) ? Math.max(0, Math.min(100, Math.round(vol))) : 100;
  merged.enabled = Boolean(merged.enabled);
  merged.onlyMyanmar = Boolean(merged.onlyMyanmar);
  merged.translateToZh = Boolean(merged.translateToZh);
  merged.allowPublicTranslationFallback = Boolean(merged.allowPublicTranslationFallback);
  merged.altClickRead = Boolean(merged.altClickRead);
  const hasIx =
    merged.inspectorX !== null &&
    merged.inspectorX !== undefined &&
    Number.isFinite(Number(merged.inspectorX));
  const hasIy =
    merged.inspectorY !== null &&
    merged.inspectorY !== undefined &&
    Number.isFinite(Number(merged.inspectorY));
  merged.inspectorX = hasIx && hasIy ? Math.round(Number(merged.inspectorX)) : null;
  merged.inspectorY = hasIx && hasIy ? Math.round(Number(merged.inspectorY)) : null;
  merged.topMost = Boolean(merged.topMost);
  if (!["auto", "edge", "google"].includes(merged.engine)) {
    merged.engine = "auto";
  }
  const maxCache = Number(merged.maxCacheItems);
  merged.maxCacheItems = Number.isFinite(maxCache)
    ? Math.max(50, Math.min(2000, Math.round(maxCache)))
    : 500;
  merged.lastSrtDir = typeof merged.lastSrtDir === "string" ? merged.lastSrtDir.slice(0, 512) : "";

  return merged;
}

/**
 * 原子排他保存配置到 config.json
 */
export function saveConfig(config) {
  const clean = sanitizeConfig(config);
  const nonce = crypto.randomBytes(6).toString("hex");
  const tmpPath = `${CONFIG_PATH}.${nonce}.tmp`;
  const content = JSON.stringify(clean, null, 2) + "\r\n";
  try {
    fs.writeFileSync(tmpPath, content, { encoding: "utf8", flag: "wx", mode: 0o600 });
    fs.renameSync(tmpPath, CONFIG_PATH);
  } catch {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // ignore
    }
    try {
      if (!fs.existsSync(CONFIG_PATH) || !fs.lstatSync(CONFIG_PATH).isSymbolicLink()) {
        fs.writeFileSync(CONFIG_PATH, content, { encoding: "utf8", mode: 0o600 });
      }
    } catch {
      // 忽略只读环境下的保存失败
    }
  }
  return clean;
}

export function getVoiceLabel(voiceId) {
  return voiceId === VOICES.male.id ? VOICES.male.label : VOICES.female.label;
}
