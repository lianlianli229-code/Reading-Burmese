import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TtsManager } from "../src/tts.mjs";
import { TranslatorManager } from "../src/translator.mjs";
import { SrtPreloader } from "../src/preloader.mjs";
import { VOICES } from "../src/config.mjs";

const SAMPLE_1 = "ကိုးစားရမလဲ ဆိုတာနဲ့။";
const SAMPLE_2 = "မင်္ဂလာပါ ခင်ဗျာ။";
const SAMPLE_3 = "ဘုရားသခင် ကောင်းချီးပေးပါစေ။";

async function main() {
  const tts = new TtsManager();
  const translator = new TranslatorManager();
  const tmpSrt = path.join(os.tmpdir(), `test-myanmar-${Date.now()}.srt`);

  try {
    console.log("1) 测试预热 Edge 长连接 + 预热后单句实时合成耗时...");
    const w0 = Date.now();
    await tts.warmup(VOICES.female.id);
    console.log(`   预热握手耗时: ${Date.now() - w0}ms`);

    const s0 = Date.now();
    const rFresh = await tts.synthesize({
      text: SAMPLE_2,
      voice: VOICES.female.id,
      rate: "+0%",
      engine: "edge",
      channel: "foreground",
    });
    console.log(
      `   单句合成: ${Date.now() - s0}ms (fromCache=${rFresh.fromCache}, bytes=${fs.statSync(rFresh.filePath).size})`
    );

    console.log("2) 测试整本 SRT 预加载 + 预加载后秒播耗时...");
    const srtContent = [
      "1",
      "00:00:01,000 --> 00:00:03,000",
      SAMPLE_1,
      "",
      "2",
      "00:00:04,000 --> 00:00:06,000",
      SAMPLE_2,
      "",
      "3",
      "00:00:07,000 --> 00:00:09,000",
      SAMPLE_3,
      "",
    ].join("\r\n");
    fs.writeFileSync(tmpSrt, srtContent, "utf8");

    await new Promise((resolve) => {
      const preloader = new SrtPreloader({
        tts,
        translator,
        onLog: () => {},
        onProgress: (st) => {
          if (st.loaded && !st.running) resolve(st);
        },
      });
      preloader.loadAndStart(tmpSrt, {
        voice: VOICES.female.id,
        rate: "+0%",
        engine: "auto",
        onlyMyanmar: true,
        translateToZh: true,
      });
    });

    const c0 = Date.now();
    const rCached = await tts.synthesize({
      text: SAMPLE_3,
      voice: VOICES.female.id,
      rate: "+0%",
      engine: "auto",
    });
    const tCached = await translator.translateToZh({ text: SAMPLE_3, engine: "auto" });
    console.log(
      `   预加载后秒播: ${Date.now() - c0}ms (audioCache=${rCached.fromCache}, transCache=${tCached.fromCache}, zh="${tCached.translatedText}")`
    );

    if (!rCached.fromCache || !tCached.fromCache) {
      throw new Error("Expected both audio and translation cache hits after SRT preload");
    }
  } finally {
    tts.close();
    translator.flushCache();
    try {
      fs.rmSync(tmpSrt, { force: true });
    } catch {
      // ignore
    }
  }
}

main().catch((err) => {
  console.error("TTS_SMOKE_FAILED:", err?.message || err);
  process.exit(1);
});
