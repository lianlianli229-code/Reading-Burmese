import fs from "node:fs";
import path from "node:path";
import { cleanSubtitleText, containsMyanmar } from "./text-utils.mjs";

const SRT_TIMECODE_RE =
  /^(\d{2}:\d{2}:\d{2}[,.:]\d{2,3})\s*-->\s*(\d{2}:\d{2}:\d{2}[,.:]\d{2,3})/;

export const MAX_SUBTITLE_FILE_BYTES = 10 * 1024 * 1024; // 10 MB 上限，防误拖入超大视频导致 OOM
export const MAX_SUBTITLE_ENTRIES = 5000;
const ALLOWED_EXTENSIONS = new Set([".srt", ".txt"]);

/**
 * 智能解码字幕文件字节（兼容 UTF-8 / UTF-8 BOM / UTF-16LE / UTF-16BE）
 * @param {Buffer} buf
 * @returns {string}
 */
export function decodeSubtitleBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return "";

  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.subarray(3).toString("utf8");
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return buf.subarray(2).toString("utf16le");
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const evenLen = (buf.length - 2) & ~1;
    const swapped = Buffer.alloc(evenLen);
    for (let i = 0; i < evenLen; i += 2) {
      swapped[i] = buf[i + 3];
      swapped[i + 1] = buf[i + 2];
    }
    return swapped.toString("utf16le");
  }

  return buf.toString("utf8");
}

/**
 * 解析 SRT 或按行分隔的纯文本字幕，返回标准化条目列表（与 Ctrl+C 清洗规则 100% 对齐）
 * @param {string} content
 * @param {{ onlyMyanmar?: boolean, maxEntries?: number }} [options]
 * @returns {Array<{ cueNumber: number, startTime: string, endTime: string, text: string }>}
 */
export function parseSrtContent(content, options = {}) {
  const onlyMyanmar = Boolean(options.onlyMyanmar);
  const maxEntries = options.maxEntries ?? MAX_SUBTITLE_ENTRIES;
  if (typeof content !== "string" || !content.trim()) {
    return [];
  }

  const normalized = content.replace(/\r\n?/g, "\n").replace(/^\uFEFF/, "");
  const hasSrtTimecodes =
    SRT_TIMECODE_RE.test(normalized) || /\n\d{2}:\d{2}:\d{2}[,.:]\d{2,3}\s*-->/.test(normalized);

  if (!hasSrtTimecodes) {
    const entries = [];
    let num = 0;
    for (const line of normalized.split("\n")) {
      if (entries.length >= maxEntries) break;
      const { text } = cleanSubtitleText(line);
      if (!text) continue;
      if (onlyMyanmar && !containsMyanmar(text)) continue;
      num++;
      entries.push({
        cueNumber: num,
        startTime: "",
        endTime: "",
        text,
      });
    }
    return entries;
  }

  const blocks = normalized.split(/\n{2,}/);
  const entries = [];
  let autoNum = 0;

  for (const block of blocks) {
    if (entries.length >= maxEntries) break;

    const lines = block
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) continue;

    let tcIdx = -1;
    let tcMatch = null;
    for (let i = 0; i < Math.min(lines.length, 3); i++) {
      const m = SRT_TIMECODE_RE.exec(lines[i]);
      if (m) {
        tcIdx = i;
        tcMatch = m;
        break;
      }
    }

    if (tcIdx === -1) continue;

    const textLines = lines.slice(tcIdx + 1);
    if (textLines.length === 0) continue;

    const stripped = textLines
      .join("\n")
      .replace(/<[^>]+>/g, "")
      .replace(/\{\\[^}]+\}/g, "");

    const { text } = cleanSubtitleText(stripped);
    if (!text) continue;
    if (onlyMyanmar && !containsMyanmar(text)) continue;

    autoNum++;
    const maybeNum =
      tcIdx > 0 && /^\d+$/.test(lines[tcIdx - 1]) ? Number(lines[tcIdx - 1]) : autoNum;

    entries.push({
      cueNumber: maybeNum,
      startTime: tcMatch[1],
      endTime: tcMatch[2],
      text,
    });
  }

  return entries;
}

/**
 * 安全校验并读取解析 SRT/TXT 字幕文件（防大文件 OOM、防非普通文件与非法扩展名）
 * @param {string} filePath
 * @param {{ onlyMyanmar?: boolean }} [options]
 */
export function loadSrtFile(filePath, options = {}) {
  if (typeof filePath !== "string" || !filePath.trim()) {
    throw new Error("文件路径无效");
  }
  const resolved = path.resolve(filePath);
  const ext = path.extname(resolved).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    throw new Error("仅支持导入 .srt 或 .txt 字幕文件");
  }

  const st = fs.lstatSync(resolved);
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error("目标不是有效的普通字幕文件");
  }
  if (st.size === 0) {
    throw new Error("字幕文件为空");
  }
  if (st.size > MAX_SUBTITLE_FILE_BYTES) {
    throw new Error("字幕文件超过 10MB 安全上限，已拒绝读取");
  }

  const buf = fs.readFileSync(resolved);
  const content = decodeSubtitleBuffer(buf);
  return parseSrtContent(content, options);
}
