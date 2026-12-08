#!/usr/bin/env bash
# 重新加载本地模型：单槽位 + 全层卸载到 GPU + 关闭投机解码。
# 用法：bash scripts/reload-local-model.sh [模型 key] [上下文长度]
# 默认加载 gemma-4-12b-it（Q5_K_M 非 QAT）；模型 key 用 `lms ls` 查。
#
# 重要：AMD 显卡请先把后端切到 Vulkan（见 README「接本地推理」一节），
# 否则 ROCm 后端会让 prefill 回退 CPU，首字延迟高达十几秒。
# 用 CLI 的 --gpu max 而非 REST API 加载，是为了确保全部层卸载到 GPU，
# REST API 加载无法指定卸载比例，容易出现 decode 在 GPU / prefill 在 CPU 的半残状态。
set -euo pipefail

LMS="$HOME/.lmstudio/bin/lms.exe"
[ -x "$LMS" ] || LMS="$HOME/.lmstudio/bin/lms"

MODEL="${1:-gemma-4-12b-it}"
CTX="${2:-8192}"

echo "==> 卸载现有实例"
"$LMS" unload --all || true

echo "==> 加载 $MODEL（ctx=$CTX, parallel=1, gpu=max, 投机解码 off）"
"$LMS" load "$MODEL" \
  --context-length "$CTX" \
  --parallel 1 \
  --gpu max \
  --no-speculative-draft-mtp \
  -y

echo
echo "==> 当前实例"
"$LMS" ps
