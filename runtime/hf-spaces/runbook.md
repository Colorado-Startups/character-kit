# Hugging Face Spaces ZeroGPU Runtime (Primary) vs. Crusoe VM (Secondary)

Hugging Face Spaces ZeroGPU (`runtime/hf-spaces/`) is the default second-system GPU lane for the 5 Creative Hero Agents. Crusoe raw `l40s-48gb.1x` VMs (`runtime/crusoe/`) remain available as the secondary dedicated-VM option.

## Runtime Comparison

| Dimension | HF Spaces ZeroGPU (`runtime/hf-spaces/`) | Crusoe VM (`runtime/crusoe/`) |
| --- | --- | --- |
| Role | Primary default buyer lane | Secondary advanced dedicated-VM option |
| GPU hardware | NVIDIA RTX Pro 6000 Blackwell (`48 GB` `large` 1x, `96 GB` `xlarge` 2x; 2026 HF ZeroGPU docs) | NVIDIA L40S `48 GB` (`l40s-48gb.1x`; Crusoe pricing read 2026-10-18) |
| Idle cost | `$0` idle compute | `~$22.24/mo` idle disk fees (`128 GB` OS + `150 GiB` persistent disk at `$0.08/GiB-mo`) |
| Free account tier | Verified email and `>30` days age, max `2` ZeroGPU Spaces, `~5` GPU-min/day | No free GPU tier |
| Paid tier | PRO `$9/mo` flat (max `10` ZeroGPU Spaces, `8x` quota, `$2/mo` credit) | `$1.50/GPU-hr` plus disk |
| Required SDK | `sdk: gradio` (Gradio 5, optional `mcp_server=True`) | Docker / ComfyUI over SSH tunnel |
| Default visibility | `private: true` | Loopback `127.0.0.1:8188` via SSH tunnel |

## Native Custody & Approval Flow

| Command | Purpose | Token & Approval Guard |
| --- | --- | --- |
| `hf_connect` | Loopback PKCE S256 sign-in (`huggingface.co/oauth/authorize`) | Reuses `oauth::Flow`; stores `__character_kit_hf_token` in OS keychain only |
| `hf_disconnect` | Cancels pending login, revokes best-effort, clears keychain | Deletes `__character_kit_hf_token` |
| `hf_whoami` | Fetches `/api/whoami-v2` and checks 30-day age + PRO status | Uses account creation timestamp / ObjectId, never `auth.accessToken.createdAt` |
| `hf_check_gated_models` | Checks `/api/models/{id}` and `HEAD` probe on gated repos | HTTP redirects disabled so Bearer token never leaves `huggingface.co` |
| `hf_create_space` | Creates private Gradio ZeroGPU Space (`POST /api/repos/create`) | Gated by Wax Seal approval digest before network call |
| `hf_upload_space` | Atomic NDJSON commit (`POST /api/spaces/{id}/commit/{rev}`) | Wax Seal digest, `dry_run` mode, 15 blocked weight extensions, `hf_` token scan |

## Space Secret & Persistent State

| Setting | Purpose | Boundary |
| --- | --- | --- |
| `HF_TOKEN` Space Secret | Optional read-only token for gated weight downloads inside hosted Space Python | Dedicated read-only token only; never copy the desktop app's write/manage OAuth token (stored in OS keychain `__character_kit_hf_token`) into a Space Secret |
| `CHARACTER_KIT_STATE_DIR` | Persistent directory storing `licences.accepted` across Space restarts | Defaults to `/data/character-kit-state` when persistent storage is mounted, else `.character-kit-state` |
| `CHARACTER_KIT_ALLOW_PATTERNS` | Comma-separated `snapshot_download` globs for required checkpoint files | Required unless `CHARACTER_KIT_ALLOW_FULL_SNAPSHOT=1` is explicitly set, preventing multi-variant repos from exhausting the 50 GB Space disk |

## Local Verification

```bash
python3 -m py_compile runtime/hf-spaces/template/app.py
python3 runtime/hf-spaces/template/app.py --dry-run
node --test runtime/hf-spaces/hf-spaces.test.mjs
```
