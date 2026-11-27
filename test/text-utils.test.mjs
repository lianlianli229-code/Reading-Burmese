import test from "node:test";
import assert from "node:assert/strict";
import {
  containsMyanmar,
  cleanSubtitleText,
  splitForGoogleTts,
  findSafeBreakIndex,
  escapeXml,
  looksLikeSensitiveSecret,
  redactForLog,
} from "../src/text-utils.mjs";
import {
  parseGoogleTranslatePayload,
  parseMyMemoryPayload,
  TranslatorManager,
} from "../src/translator.mjs";

test("containsMyanmar 正确识别缅甸语并排除中英文", () => {
  assert.equal(containsMyanmar("ကိုးစားရမလဲ ဆိုတာနဲ့။"), true);
  assert.equal(containsMyanmar("Hello 123 你好世界"), false);
  assert.equal(containsMyanmar("Mix မင်္ဂလာပါ text"), true);
  assert.equal(containsMyanmar(""), false);
  assert.equal(containsMyanmar(null), false);
});

test("cleanSubtitleText 清理 SRT 时间码、序号、表格引号与多余换行", () => {
  const srt = `12\r\n00:02:17,210 --> 00:02:19,220\r\nကိုးစားရမလဲ\r\nဆိုတာနဲ့။\r\n`;
  const res = cleanSubtitleText(srt);
  assert.equal(res.text, "ကိုးစားရမလဲ ဆိုတာနဲ့။");
  assert.equal(res.truncated, false);

  const quoted = '"ကိုးစားရမလဲ ဆိုတာနဲ့။"';
  assert.equal(cleanSubtitleText(quoted).text, "ကိုးစားရမလဲ ဆိုတာနဲ့။");

  const withDaVinciTc = "00:02:17:21\nကိုးစားရမလဲ ဆိုတာနဲ့။";
  assert.equal(cleanSubtitleText(withDaVinciTc).text, "ကိုးစားရမလဲ ဆိုတာနဲ့။");
});

test("findSafeBreakIndex 不在缅甸语组合附标处断字", () => {
  // ကိုး = က + ိ + ု + း (4 code units)
  const sample = "ကိုး".repeat(10);
  const idx = findSafeBreakIndex(sample, 10);
  // 断点后面的字符不应是组合附标
  assert.equal(sample[idx], "က");
});

test("splitForGoogleTts 按缅甸语句号 ။ 合理切分长句", () => {
  const s1 = "ကိုးစားရမလဲ ဆိုတာနဲ့။";
  const longText = `${s1} ${s1} ${s1} ${s1} ${s1}`;
  const chunks = splitForGoogleTts(longText, 50);
  assert.ok(chunks.length >= 2);
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 50, `chunk too long: ${chunk.length}`);
  }
});

test("escapeXml 正确转义 XML 特殊符号", () => {
  assert.equal(escapeXml(`<a & "b" 'c'>`), "&lt;a &amp; &quot;b&quot; &apos;c&apos;&gt;");
});

test("parseGoogleTranslatePayload 正确拼接多段译文", () => {
  const mock = [
    [
      ["该如何依靠，", "ကိုးစားရမလဲ ", null, null, 10],
      ["这件事。", "ဆိုတာနဲ့။", null, null, 10],
    ],
    null,
    "my",
  ];
  assert.equal(parseGoogleTranslatePayload(mock), "该如何依靠，这件事。");
  assert.equal(parseGoogleTranslatePayload(null), "");
});

test("parseMyMemoryPayload 正确提取中文译文", () => {
  const mock = { responseData: { translatedText: "该依靠什么。" } };
  assert.equal(parseMyMemoryPayload(mock), "该依靠什么。");
  assert.equal(parseMyMemoryPayload(null), "");
});

test("looksLikeSensitiveSecret 拦截密码、API Key、私钥与 URL，且不误伤缅甸语或正常句子", () => {
  const dummyOpenAi = "sk-" + "proj-1234567890abcdefghijklmno";
  const dummyGh = "ghp_" + "1234567890abcdefghijklmnopqrstuvwx";
  const dummyPem = "-----BEGIN " + "OPENSSH PRIVATE KEY-----\nabc";
  assert.equal(looksLikeSensitiveSecret(dummyOpenAi), true);
  assert.equal(looksLikeSensitiveSecret(dummyGh), true);
  assert.equal(looksLikeSensitiveSecret(dummyPem), true);
  assert.equal(looksLikeSensitiveSecret("Kp9#mX2$vQ8!zL4@wR"), true);
  assert.equal(looksLikeSensitiveSecret("https://internal.example.com/admin?token=123"), true);

  assert.equal(looksLikeSensitiveSecret("ကိုးစားရမလဲ ဆိုတာနဲ့။"), false);
  assert.equal(looksLikeSensitiveSecret("Hello world this is a normal subtitle line."), false);
  assert.equal(redactForLog(dummyGh), "[REDACTED_SENSITIVE_TEXT]");
});

test("TranslatorManager 内部纵深防御直接拒绝外发敏感凭据（DEC-01 方案B保护）", async () => {
  const tm = new TranslatorManager();
  const fakeKey = "sk-" + "proj-1234567890abcdefghijklmno";
  await assert.rejects(() => tm.translateToZh({ text: fakeKey }), /安全拦截/);
});
