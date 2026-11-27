// 缅甸语 Unicode 区块：主区 (1000-109F) + 扩展A (AA60-AA7F) + 扩展B (A9E0-A9FF)
const MYANMAR_CHAR_RE = /[\u1000-\u109F\uAA60-\uAA7F\uA9E0-\uA9FF]/;

// 缅甸语组合附加符号（元音附标、介音、杀音符、声调等），切分文本时不能与前面的辅音拆开
const MYANMAR_COMBINING_RE =
  /[\u102B-\u103E\u1056-\u1059\u105E-\u1060\u1062-\u1064\u1067-\u106D\u1071-\u1074\u1082-\u108D\u108F\u109A-\u109D\uFE00-\uFE0F]/;

// SRT / 达芬奇时间码行（如 00:02:17,210 --> 00:02:19,220 或 00:02:17:21）
const TIMECODE_LINE_RE =
  /^\s*\d{2}:\d{2}:\d{2}[:.,]\d{2,3}(?:\s*-->\s*\d{2}:\d{2}:\d{2}[:.,]\d{2,3})?\s*$/;

const CONTROL_CHARS_RE = /[\uFEFF\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;

// 常见高危密钥 / 令牌 / 私钥 / URL 模式（用于在关闭“仅缅语”时防止误将剪贴板密码外发第三方云接口）
const SECRET_PATTERNS = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i,
  /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{16,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,})\b/,
  /^eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}$/,
  /^\s*Bearer\s+[A-Za-z0-9._~+/=-]{16,}\s*$/i,
  /^https?:\/\/\S+$/i,
];

/**
 * 判断文本是否包含缅甸语字符
 * @param {string} text
 * @returns {boolean}
 */
export function containsMyanmar(text) {
  return typeof text === "string" && MYANMAR_CHAR_RE.test(text);
}

/**
 * 检测剪贴板文本是否疑似密码、API 密钥、私钥或连接串（防止关闭“仅缅语”时外泄到第三方 TTS/翻译）
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeSensitiveSecret(text) {
  if (typeof text !== "string") return false;
  const trimmed = text.trim();
  if (!trimmed || containsMyanmar(trimmed)) return false;

  for (const re of SECRET_PATTERNS) {
    if (re.test(trimmed)) return true;
  }

  // 单行无空格长随机串（如密码管理器生成的 >=14 位混合大小写/数字/符号密码或 Hex 密钥）
  if (!/\s/.test(trimmed) && trimmed.length >= 14 && /^[\x21-\x7E]+$/.test(trimmed)) {
    let classes = 0;
    if (/[a-z]/.test(trimmed)) classes++;
    if (/[A-Z]/.test(trimmed)) classes++;
    if (/[0-9]/.test(trimmed)) classes++;
    if (/[^A-Za-z0-9]/.test(trimmed)) classes++;
    if (classes >= 3) return true;
    if (/^[0-9a-fA-F]{32,}$/.test(trimmed)) return true;
  }

  return false;
}

/**
 * 终端日志预览脱敏与长度截断
 * @param {string} text
 * @param {number} [maxLen=80]
 * @returns {string}
 */
export function redactForLog(text, maxLen = 80) {
  if (typeof text !== "string" || !text) return "";
  if (looksLikeSensitiveSecret(text)) return "[REDACTED_SENSITIVE_TEXT]";
  return text.length > maxLen ? `${text.slice(0, maxLen)}...` : text;
}

/**
 * 清洗从达芬奇字幕面板、SRT 或表格复制出来的文本
 * @param {string} raw
 * @param {number} [maxChars=800]
 * @returns {{ text: string, truncated: boolean }}
 */
export function cleanSubtitleText(raw, maxChars = 800) {
  if (typeof raw !== "string") {
    return { text: "", truncated: false };
  }

  let normalized = raw
    .replace(/\r\n?/g, "\n")
    .replace(CONTROL_CHARS_RE, "")
    .replace(/\u200B/g, "");

  const lines = normalized.split("\n");
  const hasTimecode = lines.some((line) => TIMECODE_LINE_RE.test(line));

  const keptLines = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (TIMECODE_LINE_RE.test(trimmed)) continue;
    if (hasTimecode && /^\d+$/.test(trimmed)) continue;
    keptLines.push(trimmed);
  }

  let cleaned = keptLines.join(" ").replace(/[ \t]+/g, " ").trim();

  // 去除从表格/CSV 复制时自带的外层成对引号
  if (
    cleaned.length >= 2 &&
    ((cleaned.startsWith('"') && cleaned.endsWith('"')) ||
      (cleaned.startsWith("“") && cleaned.endsWith("”")))
  ) {
    cleaned = cleaned.slice(1, -1).replace(/""/g, '"').trim();
  }

  if (cleaned.length <= maxChars) {
    return { text: cleaned, truncated: false };
  }

  const cutIndex = findSafeBreakIndex(cleaned, maxChars);
  return {
    text: cleaned.slice(0, cutIndex).trim(),
    truncated: true,
  };
}

/**
 * 在 <= limit 范围内寻找不会破坏缅甸语音节的安全断点
 * @param {string} text
 * @param {number} limit
 * @returns {number}
 */
export function findSafeBreakIndex(text, limit) {
  if (text.length <= limit) return text.length;

  const minPreferred = Math.floor(limit * 0.5);

  // 1. 优先在缅甸语句号 ။ / 英文句末标点后断句
  for (let i = limit; i >= minPreferred; i--) {
    const ch = text[i - 1];
    if (ch === "။" || ch === "." || ch === "!" || ch === "?" || ch === "。") {
      return i;
    }
  }

  // 2. 其次在缅甸语顿号 ၊ / 逗号 / 空格处断开
  for (let i = limit; i >= minPreferred; i--) {
    const ch = text[i - 1];
    if (ch === "၊" || ch === "," || ch === "，" || ch === ";" || ch === " ") {
      return i;
    }
  }

  // 3. 兜底：避免在缅甸语组合附标前切开（退回到当前音节基字之前）
  let idx = limit;
  while (idx > 1 && MYANMAR_COMBINING_RE.test(text[idx])) {
    idx--;
  }
  return idx > 0 ? idx : limit;
}

/**
 * 将长文本安全切分为适合 Google Translate TTS 的短分片
 * @param {string} text
 * @param {number} [maxLen=150]
 * @returns {string[]}
 */
export function splitForGoogleTts(text, maxLen = 150) {
  const trimmed = (text || "").trim();
  if (!trimmed) return [];
  if (trimmed.length <= maxLen) return [trimmed];

  const chunks = [];
  let remaining = trimmed;

  while (remaining.length > maxLen) {
    const idx = findSafeBreakIndex(remaining, maxLen);
    const part = remaining.slice(0, idx).trim();
    if (part) chunks.push(part);
    remaining = remaining.slice(idx).trim();
  }

  if (remaining) chunks.push(remaining);
  return chunks;
}

/**
 * XML 特殊字符转义
 * @param {string} text
 * @returns {string}
 */
export function escapeXml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}
