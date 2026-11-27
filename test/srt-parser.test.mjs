import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { decodeSubtitleBuffer, loadSrtFile, parseSrtContent } from "../src/srt-parser.mjs";

test("parseSrtContent 正确解析标准 SRT 多行字幕并去 HTML/ASS 标签", () => {
  const srt = [
    "1",
    "00:00:01,000 --> 00:00:03,500",
    "<i>ကိုးစားရမလဲ</i>",
    "ဆိုတာနဲ့။",
    "",
    "2",
    "00:00:04,000 --> 00:00:06,200",
    "{\\an8}မင်္ဂလာပါ ခင်ဗျာ။",
    "",
    "3",
    "00:00:07,000 --> 00:00:09,000",
    "English only line",
  ].join("\r\n");

  const myOnly = parseSrtContent(srt, { onlyMyanmar: true });
  assert.equal(myOnly.length, 2);
  assert.equal(myOnly[0].cueNumber, 1);
  assert.equal(myOnly[0].text, "ကိုးစားရမလဲ ဆိုတာနဲ့။");
  assert.equal(myOnly[1].cueNumber, 2);
  assert.equal(myOnly[1].text, "မင်္ဂလာပါ ခင်ဗျာ။");

  const all = parseSrtContent(srt, { onlyMyanmar: false });
  assert.equal(all.length, 3);
  assert.equal(all[2].text, "English only line");
});

test("parseSrtContent 兼容纯文本按行字幕 (.txt)", () => {
  const txt = "ကိုးစားရမလဲ ဆိုတာနဲ့။\n\nမင်္ဂလာပါ။\n";
  const entries = parseSrtContent(txt, { onlyMyanmar: true });
  assert.equal(entries.length, 2);
  assert.equal(entries[0].text, "ကိုးစားရမလဲ ဆိုတာနဲ့။");
  assert.equal(entries[1].text, "မင်္ဂလာပါ။");
});

test("decodeSubtitleBuffer 兼容 UTF-8 BOM 与 UTF-16LE BOM", () => {
  const sample = "မင်္ဂလာပါ။";
  const utf8Bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(sample, "utf8")]);
  assert.equal(decodeSubtitleBuffer(utf8Bom), sample);

  const utf16Le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(sample, "utf16le")]);
  assert.equal(decodeSubtitleBuffer(utf16Le), sample);
});

test("loadSrtFile 拒绝非 .srt/.txt 扩展名文件", () => {
  const badFile = path.join(os.tmpdir(), `bad-video-${Date.now()}.mp4`);
  fs.writeFileSync(badFile, "dummy");
  try {
    assert.throws(() => loadSrtFile(badFile), /仅支持导入 \.srt 或 \.txt/);
  } finally {
    fs.rmSync(badFile, { force: true });
  }
});
