---
title: Character Kit ZeroGPU Base
emoji: "✨"
colorFrom: blue
colorTo: indigo
sdk: gradio
sdk_version: 5.31.0
app_file: app.py
suggested_hardware: zero-a10g
pinned: false
---

# Character Kit ZeroGPU Base Space

Private-by-default Gradio 5 runtime for Colorado Startups Creative Hero Agents on Hugging Face Spaces ZeroGPU (NVIDIA RTX Pro 6000 Blackwell).

| Setting | Default | Notes |
| --- | --- | --- |
| Visibility | `private: true` | Buyer-owned Space stays private unless explicitly changed |
| SDK | `gradio` (`5.31.0`) | Required by Hugging Face ZeroGPU |
| Hardware | `zero-a10g` | `large` 48 GB VRAM (1x quota) or `xlarge` 96 GB VRAM (2x quota), `$0` idle |
| Licence gate | `licence_gate.py --check` | Fails closed before any weight download |
| MCP server | `CHARACTER_KIT_MCP_SERVER=0` | Set to `1` to launch Gradio 5 with `mcp_server=True` |
| Gated weights | `HF_TOKEN` Space secret | Read only inside native CPU caching; redacted from logs and errors |
