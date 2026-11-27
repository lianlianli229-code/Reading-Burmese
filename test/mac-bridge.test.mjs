import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { timingSafeTokenMatch, validatePlayableMp3Path } from "../src/mac-bridge.mjs";
import { buildMacControlPanelHtml } from "../src/mac-panel-ui.mjs";

test("timingSafeTokenMatch 正确做常量时间比对并防长度不匹配异常", () => {
  assert.equal(timingSafeTokenMatch("abcdef123456", "abcdef123456"), true);
  assert.equal(timingSafeTokenMatch("abcdef123456", "abcdef123457"), false);
  assert.equal(timingSafeTokenMatch("short", "much_longer_token"), false);
  assert.equal(timingSafeTokenMatch("", ""), false);
  assert.equal(timingSafeTokenMatch(null, "abc"), false);
});

test("validatePlayableMp3Path 仅放行真实 .mp3 普通文件并拒绝其他扩展名", () => {
  const okMp3 = path.join(os.tmpdir(), `mac-test-${Date.now()}.mp3`);
  const badWav = path.join(os.tmpdir(), `mac-test-${Date.now()}.wav`);
  fs.writeFileSync(okMp3, Buffer.alloc(256, 1));
  fs.writeFileSync(badWav, Buffer.alloc(256, 1));
  try {
    assert.equal(validatePlayableMp3Path(okMp3), path.resolve(okMp3));
    assert.throws(() => validatePlayableMp3Path(badWav), /仅允许播放本地 \.mp3/);
    assert.throws(() => validatePlayableMp3Path(""), /音频路径为空/);
  } finally {
    fs.rmSync(okMp3, { force: true });
    fs.rmSync(badWav, { force: true });
  }
});

test("buildMacControlPanelHtml 包含 CSRF 头与纯文本渲染保护（无 innerHTML）", () => {
  const html = buildMacControlPanelHtml();
  assert.ok(html.includes("X-Requested-With"));
  assert.equal(html.includes("innerHTML"), false);
});
