/**
 * macOS 本地控制面板前端页面（纯 textContent 渲染防 XSS，配合同源 HttpOnly 会话与自定义头防 CSRF）
 */
export function buildMacControlPanelHtml() {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>达芬奇 · 缅甸语字幕朗读 & 中文翻译器 (macOS)</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; background: #1A1B1F; color: #E6E8EE; }
  .wrap { max-width: 560px; margin: 14px auto; padding: 14px; background: #202229; border: 1px solid #333642; border-radius: 10px; box-shadow: 0 10px 28px rgba(0,0,0,0.45); }
  .row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; }
  .status { display: flex; align-items: center; gap: 7px; font-weight: 600; font-size: 13px; }
  .dot { width: 9px; height: 9px; border-radius: 50%; background: #22C55E; }
  button, select { background: #2A2D36; color: #E6E8EE; border: 1px solid #3A3D47; border-radius: 6px; padding: 5px 10px; font-size: 12px; cursor: pointer; }
  button:hover:not(:disabled) { opacity: 0.86; }
  button:disabled { opacity: 0.4; cursor: default; }
  .primary { background: #D95D39; border-color: #E06C4F; color: #FFF; font-weight: 600; }
  .srt-bar { background: #181A20; border: 1px dashed #3A4254; border-radius: 7px; padding: 8px 10px; margin-bottom: 10px; }
  .srt-bar.drag { border-color: #22C55E; background: #1A2420; }
  progress { width: 100%; height: 5px; margin-top: 6px; accent-color: #22C55E; }
  textarea { width: 100%; box-sizing: border-box; background: #121317; color: #F5F7FA; border: 1px solid #333642; border-radius: 7px; padding: 8px 10px; font-size: 15px; resize: vertical; min-height: 70px; font-family: "Myanmar MN", "Padauk", -apple-system, sans-serif; }
  .trans-box { background: #14161C; border: 1px solid #2E3340; border-radius: 7px; padding: 8px 10px; margin: 8px 0 10px; }
  .trans-head { display: flex; justify-content: space-between; align-items: center; font-size: 11.5px; color: #E6B86A; margin-bottom: 5px; }
  .trans-text { color: #F5DFA8; font-size: 13.5px; min-height: 40px; white-space: pre-wrap; word-break: break-word; }
  .hint { font-size: 11.5px; color: #9CA3AF; margin-top: 6px; }
  label { font-size: 12px; display: inline-flex; align-items: center; gap: 4px; cursor: pointer; }
</style>
</head>
<body>
<div class="wrap">
  <div class="row">
    <div class="status"><span class="dot" id="dot"></span><span id="statusText">初始化中...</span></div>
    <div style="display:flex;gap:6px;align-items:center;">
      <button id="voiceBtn">女声 (Nilar)</button>
      <select id="rateSelect">
        <option value="-25%">0.75x</option>
        <option value="-15%">0.85x</option>
        <option value="+0%" selected>1.0x</option>
        <option value="+15%">1.15x</option>
        <option value="+30%">1.3x</option>
      </select>
    </div>
  </div>

  <div class="srt-bar" id="dropZone">
    <div class="row" style="margin-bottom:0;">
      <div style="display:flex;gap:5px;align-items:center;">
        <button id="loadSrtBtn" style="background:#2C3E55;color:#E8F1FF;">📂 预加载SRT</button>
        <button id="prevBtn" disabled title="上一句">◀</button>
        <button id="nextBtn" disabled title="下一句">▶</button>
        <button id="clearSrtBtn" style="display:none;" title="清除">×</button>
      </div>
      <span id="srtLabel" style="font-size:11.5px;color:#A5B4CC;">拖入或导入 .srt/.txt 整本预加载 → 0ms 秒播</span>
    </div>
    <progress id="srtProgress" value="0" max="100" style="display:none;"></progress>
    <input type="file" id="fileInput" accept=".srt,.txt" style="display:none;" />
  </div>

  <textarea id="subtitleBox" placeholder="在达芬奇检查器选中缅文字幕按 Command+C 自动朗读并翻译；也可粘贴后按 Command+Enter 朗读"></textarea>

  <div class="trans-box">
    <div class="trans-head">
      <span>中文译文 <small id="transMeta" style="color:#7E8696;margin-left:6px;">就绪</small></span>
      <button id="copyTransBtn" style="padding:2px 8px;font-size:11px;">复制译文</button>
    </div>
    <div class="trans-text" id="transBox">复制缅甸语字幕后，此处自动显示中文译文</div>
  </div>

  <div class="row" style="margin-bottom:4px;">
    <div style="display:flex;gap:6px;">
      <button class="primary" id="rereadBtn">▶ 朗读/重读</button>
      <button id="stopBtn">■ 停止</button>
      <button id="toggleBtn">⏸ 暂停监听</button>
    </div>
    <div style="display:flex;gap:8px;align-items:center;">
      <label style="color:#E6B86A;"><input type="checkbox" id="transCheck" checked /> 译中</label>
      <label><input type="checkbox" id="myCheck" checked /> 仅缅语</label>
      <label>音量 <input type="range" id="volRange" min="0" max="100" value="100" style="width:62px;" /> <span id="volText">100%</span></label>
    </div>
  </div>

  <div class="hint" id="detailLabel">在达芬奇按 Command+C 自动朗读并翻译 · 拖入 .srt 整本秒播</div>
</div>
<script>
const $ = (id) => document.getElementById(id);
let updating = false;

async function postAction(payload) {
  await fetch("/api/action", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Requested-With": "DaVinciMyanmarTTS" },
    body: JSON.stringify(payload),
  });
}

function applyState(st) {
  updating = true;
  try {
    const cfg = st.config || {};
    $("voiceBtn").textContent = cfg.voice === "my-MM-ThihaNeural" ? "男声 (Thiha)" : "女声 (Nilar)";
    if (cfg.rate) $("rateSelect").value = cfg.rate;
    if (typeof cfg.volume === "number") {
      $("volRange").value = cfg.volume;
      $("volText").textContent = cfg.volume + "%";
    }
    $("toggleBtn").textContent = cfg.enabled ? "⏸ 暂停监听" : "▶ 恢复监听";
    $("transCheck").checked = Boolean(cfg.translateToZh);
    $("myCheck").checked = Boolean(cfg.onlyMyanmar);
    if (st.lastText && document.activeElement !== $("subtitleBox")) {
      $("subtitleBox").value = st.lastText;
    }
    if (st.statusText) $("statusText").textContent = st.statusText;
    if (st.detailText) $("detailLabel").textContent = st.detailText;
    const colors = { playing: "#3B82F6", loading: "#F59E0B", paused: "#6B7280", error: "#EF4444", idle: "#22C55E" };
    $("dot").style.background = colors[st.statusKind] || "#22C55E";
    if (st.translation) {
      $("transBox").textContent = st.translation.text || "（中文翻译已关闭）";
      $("transMeta").textContent = st.translation.meta || "";
    }
    if (st.srt) {
      const s = st.srt;
      $("prevBtn").disabled = !s.loaded;
      $("nextBtn").disabled = !s.loaded;
      $("clearSrtBtn").style.display = s.loaded ? "inline-block" : "none";
      $("srtProgress").style.display = s.loaded ? "block" : "none";
      if (!s.loaded) {
        $("srtLabel").textContent = "拖入或导入 .srt/.txt 整本预加载 → 0ms 秒播";
      } else {
        const pct = s.total > 0 ? Math.min(100, Math.round((s.done + s.failed) * 100 / s.total)) : 100;
        $("srtProgress").value = pct;
        const pos = s.currentIndex >= 0 ? " · 第 " + (s.currentIndex + 1) + "/" + s.totalCues + " 句" : "";
        $("srtLabel").textContent = (s.running ? "预加载 " : "⚡ ") + s.fileName + " (" + s.done + "/" + s.total + ")" + pos;
      }
    }
  } finally {
    updating = false;
  }
}

const es = new EventSource("/api/events");
es.onmessage = (ev) => {
  try { applyState(JSON.parse(ev.data)); } catch {}
};

$("voiceBtn").onclick = () => postAction({ type: "toggle_voice" });
$("rateSelect").onchange = () => !updating && postAction({ type: "set_rate", rate: $("rateSelect").value });
$("rereadBtn").onclick = () => postAction({ type: "reread", text: $("subtitleBox").value });
$("stopBtn").onclick = () => postAction({ type: "stop" });
$("toggleBtn").onclick = () => postAction({ type: "toggle_enabled" });
$("transCheck").onchange = () => !updating && postAction({ type: "toggle_translate", value: $("transCheck").checked });
$("myCheck").onchange = () => !updating && postAction({ type: "toggle_only_myanmar", value: $("myCheck").checked });
$("volRange").onchange = () => {
  $("volText").textContent = $("volRange").value + "%";
  if (!updating) postAction({ type: "set_volume", volume: Number($("volRange").value) });
};
$("prevBtn").onclick = () => postAction({ type: "srt_prev" });
$("nextBtn").onclick = () => postAction({ type: "srt_next" });
$("clearSrtBtn").onclick = () => postAction({ type: "clear_srt" });
$("copyTransBtn").onclick = async () => {
  const txt = $("transBox").textContent || "";
  if (!txt || txt.startsWith("复制缅甸语字幕后")) return;
  await postAction({ type: "copy_translation", text: txt });
};
$("subtitleBox").onkeydown = (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
    e.preventDefault();
    postAction({ type: "speak_manual", text: $("subtitleBox").value });
  }
};
$("loadSrtBtn").onclick = () => $("fileInput").click();

async function uploadSrtFile(file) {
  if (!file) return;
  const name = (file.name || "").toLowerCase();
  if (!name.endsWith(".srt") && !name.endsWith(".txt")) {
    $("detailLabel").textContent = "仅支持导入 .srt 或 .txt 字幕文件";
    return;
  }
  if (file.size > 10 * 1024 * 1024) {
    $("detailLabel").textContent = "字幕文件超过 10MB 上限，已拒绝导入";
    return;
  }
  const content = await file.text();
  await postAction({ type: "upload_srt", fileName: file.name, content });
}

$("fileInput").onchange = () => uploadSrtFile($("fileInput").files[0]);
const dz = $("dropZone");
dz.ondragover = (e) => { e.preventDefault(); dz.classList.add("drag"); };
dz.ondragleave = () => dz.classList.remove("drag");
dz.ondrop = (e) => {
  e.preventDefault();
  dz.classList.remove("drag");
  if (e.dataTransfer?.files?.length) uploadSrtFile(e.dataTransfer.files[0]);
};
</script>
</body>
</html>`;
}
