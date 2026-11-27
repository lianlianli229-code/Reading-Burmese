#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

printf '\033]0;DaVinci Myanmar Subtitle TTS (macOS)\007'

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "[错误] 此启动脚本专用于 macOS 系统；Windows 请双击运行 启动缅甸语字幕朗读器.bat"
  read -r -p "按回车键退出..." _ || true
  exit 1
fi

# Finder 双击启动时默认 PATH 不含 Homebrew / Volta / fnm / nvm，按固定可信路径安全补全
for candidate in \
  "/opt/homebrew/bin" \
  "/usr/local/bin" \
  "$HOME/.volta/bin" \
  "$HOME/.local/share/fnm/aliases/default/bin" \
  "$HOME/.fnm/aliases/default/bin"
do
  if [[ -d "$candidate" ]]; then
    export PATH="$candidate:$PATH"
  fi
done

if ! command -v node >/dev/null 2>&1 && [[ -d "$HOME/.nvm/versions/node" ]]; then
  LATEST_NVM_BIN="$(find "$HOME/.nvm/versions/node" -maxdepth 2 -type d -name bin 2>/dev/null | sort | tail -n 1 || true)"
  if [[ -n "$LATEST_NVM_BIN" && -d "$LATEST_NVM_BIN" ]]; then
    export PATH="$LATEST_NVM_BIN:$PATH"
  fi
fi

if ! command -v node >/dev/null 2>&1; then
  echo "[错误] 未找到 Node.js 环境。"
  echo "请先前往 https://nodejs.org/ 下载安装 macOS 版 Node.js LTS（或运行 brew install node）。"
  read -r -p "按回车键退出..." _ || true
  exit 1
fi

if [[ ! -f "node_modules/msedge-tts/package.json" ]]; then
  echo "[提示] 首次运行，正在安全安装依赖 (msedge-tts)..."
  if ! npm install --ignore-scripts --no-fund --no-audit; then
    echo "[错误] 依赖安装失败，请检查网络连接后重试。"
    read -r -p "按回车键退出..." _ || true
    exit 1
  fi
fi

echo "[启动] 正在启动 DaVinci 缅甸语字幕朗读与中文翻译器 (macOS)..."
set +e
node "src/main.mjs"
EXIT_CODE=$?
set -e

if [[ "$EXIT_CODE" -ne 0 ]]; then
  echo ""
  echo "[错误] 程序异常退出 (代码: $EXIT_CODE)。"
  read -r -p "按回车键关闭窗口..." _ || true
fi

exit "$EXIT_CODE"
