# 本地推理调优与跨域代理指南

## 一、接入本地推理（LM Studio / Ollama）

1. 启动 LM Studio 的 Local Server（默认 `http://127.0.0.1:1234/v1`）。
2. LM Studio 需在 Developer 页勾选 **Enable CORS**；Ollama 需设置环境变量 `OLLAMA_ORIGINS=*` 后重启。
3. 在「设置 → 模型与引擎 → 接口与模型」里点「拉取模型列表」，模型名留空会自动识别（优先挑 `qwen` 系）。

### 本地 `llama.cpp` 系模型建议

* **AMD 显卡务必用 Vulkan 后端，不要用 ROCm 后端**：
  实测 RX 7800 XT 上 ROCm 后端会让 prefill（prompt eval）回退到 CPU，速度降至 0.4 tok/s、首字延迟 18 秒；换 Vulkan 后 prefill 回到 78 tok/s、首字延迟近乎为 0、decode 45+ tok/s。
  切换方法：关闭 LM Studio，编辑 `~/.lmstudio/.internal/backend-preferences-v2.json`，把 `formatDefaults.gguf` 改成 `llama.cpp-win-x86_64-vulkan-avx2`（versions 里对应写 `2.86.0`），再重启。NVIDIA 显卡使用默认 CUDA 后端即可。
* **开启 Flash Attention**：分层异构 V 维度的模型不开会慢一个数量级（AMD ROCm 下 FA 相关算子会回退 CPU，也是推荐 Vulkan 的原因之一）。
* **`parallel = 1`**：并发开高会显著拖慢 prefill。
* **全层卸载**：CLI 加载时使用 `--gpu max`，避免出现 decode 在 GPU、prefill 在 CPU 的半残状态。
* **思考型模型**：默认带 `reasoning_effort: "none"` 关掉思考，首字延迟从数秒降到 0.3 秒左右；需要推理时在设置里关闭该开关。Gemma 4 等模型的 reasoning 会先消耗 `max_tokens`，若正文为空可把上限调大（如 1200+）。
* **抗抽风默认采样**：默认 `temperature 0.75` / `top_p 0.9` / `min_p 0.05` / `repetition_penalty 1.05` 用于压制小模型在中文里混入孤立英文词。`min_p` 与 `repetition_penalty` 仅对本地服务发送，云端接口不会收到不兼容字段。

---

## 二、跨域与代理

纯前端直连接口时，若上游未开启 CORS 会被浏览器拦截。提供两种解决方式：

1. **本地开发 / 预览模式**：`vite.config.ts` 已内置 `/__llm_proxy` 零配置代理中间件，本地运行时自动生效。
2. **个人站 / 生产环境**：部署仓库内的 `workers/llm-proxy.js`（Cloudflare Workers，零依赖）：

```bash
wrangler deploy workers/llm-proxy.js --name starlore-llm-proxy
# 环境变量：UPSTREAM_BASE=https://api.openai.com/v1，UPSTREAM_KEY=sk-...（可选）
# 前端 Base URL 填写 https://starlore-llm-proxy.<子域>.workers.dev/v1
```

Worker 只做转发：补全跨域头、透传 `Authorization`、原样回传 SSE 流式响应，不缓存也不落盘。
