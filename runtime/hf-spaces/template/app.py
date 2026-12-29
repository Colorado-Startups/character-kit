#!/usr/bin/env python3
"""Gradio 5 ZeroGPU base template for Colorado Startups Creative Hero Agents.

Enforces fail-closed licence checks (licence_gate.py) before any weight download, caches bounded
model snapshots (via allow_patterns) on CPU outside @spaces.GPU, redacts HF_TOKEN / hf_... secrets
from logs and error text, and optionally exposes Gradio 5 mcp_server=True when
CHARACTER_KIT_MCP_SERVER=1.

Credential boundary: hosted Spaces read a dedicated read-only HF_TOKEN Space Secret for gated
weight downloads and never receive the desktop app's write/manage OAuth token (OS keychain only).

Run local dry-run verification without GPU or third-party dependencies:
    python3 app.py --dry-run
"""

from __future__ import annotations

import contextlib
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence

APP_DIR = Path(__file__).resolve().parent
DEFAULT_PACKAGE_ID = "character-kit-hf-base"
DEFAULT_MODEL_ID = ""
DEFAULT_GPU_DURATION_SECONDS = 60
DEFAULT_MCP_SERVER_ENABLED = False
DEFAULT_ALLOW_PATTERNS: tuple[str, ...] = ()

PKG_ID = os.environ.get("CHARACTER_KIT_PACKAGE_ID", DEFAULT_PACKAGE_ID)
MODEL_ID = os.environ.get("CHARACTER_KIT_MODEL_ID", DEFAULT_MODEL_ID)
GPU_DURATION_SECONDS = int(
    os.environ.get("CHARACTER_KIT_GPU_DURATION", str(DEFAULT_GPU_DURATION_SECONDS))
)
_MCP_RAW = os.environ.get("CHARACTER_KIT_MCP_SERVER")
MCP_SERVER_ENABLED = (
    DEFAULT_MCP_SERVER_ENABLED
    if _MCP_RAW is None
    else _MCP_RAW.strip().lower() in ("1", "true", "yes")
)
_PATTERNS_RAW = os.environ.get("CHARACTER_KIT_ALLOW_PATTERNS")
ALLOW_PATTERNS: tuple[str, ...] = (
    DEFAULT_ALLOW_PATTERNS
    if _PATTERNS_RAW is None
    else tuple(p.strip() for p in _PATTERNS_RAW.split(",") if p.strip())
)
ALLOW_FULL_SNAPSHOT = os.environ.get("CHARACTER_KIT_ALLOW_FULL_SNAPSHOT", "0").strip() == "1"

HF_TOKEN_PATTERN = re.compile(r"(?<![A-Za-z0-9])hf_[A-Za-z0-9]{8,}")

# Mirrors policy/index.mjs MODEL_WEIGHT_EXTENSIONS (15 blocked extensions).
BLOCKED_WEIGHT_EXTENSIONS = (
    ".safetensors",
    ".ckpt",
    ".pt",
    ".pth",
    ".bin",
    ".gguf",
    ".onnx",
    ".engine",
    ".trt",
    ".sft",
    ".pkl",
    ".h5",
    ".tflite",
    ".mlmodel",
    ".mlpackage",
)

try:
    import spaces  # type: ignore[import-not-found]
except ImportError:
    spaces = None


def _gpu_decorator(duration: int = 60) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    """Uses @spaces.GPU when running on Hugging Face ZeroGPU, else a local pass-through."""
    if spaces is not None and hasattr(spaces, "GPU"):
        return spaces.GPU(duration=duration)

    def _passthrough(fn: Callable[..., Any]) -> Callable[..., Any]:
        return fn

    return _passthrough


def redact_secrets(text: str) -> str:
    """Strips the active HF_TOKEN env value and any hf_... token pattern from diagnostic text."""
    out = str(text)
    env_token = os.environ.get("HF_TOKEN", "")
    if env_token:
        out = out.replace(env_token, "...")
    return HF_TOKEN_PATTERN.sub("hf_...", out)


def resolve_licence_gate(pkg_dir: Path = APP_DIR) -> Path:
    """Finds licence_gate.py in the bundled Space folder or sibling runtime/crusoe/."""
    bundled = pkg_dir / "licence_gate.py"
    if bundled.is_file():
        return bundled
    repo_canonical = pkg_dir.parent.parent / "crusoe" / "licence_gate.py"
    if repo_canonical.is_file():
        return repo_canonical
    raise FileNotFoundError("licence_gate.py not found in Space bundle or runtime/crusoe/")


def find_blocked_weight_files(root_dir: Path = APP_DIR) -> List[str]:
    """Lists any files under root_dir matching the 15 blocked model-weight extensions."""
    found: List[str] = []
    for path in sorted(root_dir.rglob("*")):
        if not path.is_file():
            continue
        lower = path.name.lower()
        if any(lower.endswith(ext) for ext in BLOCKED_WEIGHT_EXTENSIONS):
            found.append(str(path.relative_to(root_dir)))
    return found


REFUSED_LICENCE_CLASSES = ("noncommercial", "territory-limited", "unstated")


def _sanitize_row_field(value: str, label: str) -> str:
    clean = str(value).strip()
    if not clean or "|" in clean or "\n" in clean or "\r" in clean or "\x00" in clean:
        raise ValueError(f"Invalid {label} for licence gate MODELS row")
    return clean


def validate_manifest_permissions(pkg_dir: Path = APP_DIR, pkg_id: str = PKG_ID) -> Dict[str, Any]:
    """Fails closed on non-commercial, territory-limited, or unstated licences."""
    manifest_path = pkg_dir / "licences.json"
    data = json.loads(manifest_path.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or data.get("schema") != "licences/1":
        raise RuntimeError(f"{manifest_path} is not a valid licences/1 manifest")
    if data.get("package") != pkg_id:
        raise RuntimeError(
            f"{manifest_path} belongs to package {data.get('package')!r}, expected {pkg_id!r}"
        )
    lics = data.get("licences")
    if not isinstance(lics, list) or not lics:
        raise RuntimeError(f"{manifest_path} declares no licences")
    for lic in lics:
        lid = lic.get("id", "<unknown>")
        cls = lic.get("class")
        if cls in REFUSED_LICENCE_CLASSES:
            raise RuntimeError(f"Licence {lid!r} has refused class {cls!r}")
        if lic.get("commercial_model_use") is not True or lic.get("commercial_outputs") is not True:
            raise RuntimeError(
                f"Licence {lid!r} does not permit commercial model use and commercial outputs"
            )
    return data


def build_model_rows(
    model_id: Optional[str] = None,
    pkg_dir: Path = APP_DIR,
    allow_template_placeholder: bool = False,
) -> List[str]:
    """Builds explicit MODELS rows from model_id rather than trusting licences.json alone."""
    raw_id = (model_id or "").strip()
    if raw_id:
        clean_id = _sanitize_row_field(raw_id, "model_id")
        if "/" not in clean_id or clean_id.count("/") != 1:
            raise ValueError(f"Invalid model_id {clean_id!r}; expected owner/name")
        return [f"base|{clean_id}|model|{clean_id}|https://huggingface.co/{clean_id}|0||"]
    if not allow_template_placeholder:
        raise RuntimeError("CHARACTER_KIT_MODEL_ID is required outside --dry-run")
    manifest_path = pkg_dir / "licences.json"
    data = json.loads(manifest_path.read_text(encoding="utf-8"))
    rows: List[str] = []
    for lic in data.get("licences", []):
        url = _sanitize_row_field(str(lic.get("url", "https://huggingface.co")), "url")
        name = _sanitize_row_field(str(lic.get("name", "model")), "name")
        for filename in lic.get("files", []):
            clean_file = _sanitize_row_field(str(filename), "file")
            rows.append(f"base|{name}|template|{clean_file}|{url}|0||")
    return rows


def resolve_state_dir() -> Path:
    """Returns persistent licence-acceptance state directory for non-dry-run starts.

    Uses CHARACTER_KIT_STATE_DIR when set, else /data/character-kit-state when Hugging Face
    persistent storage is mounted and writable, else APP_DIR/.character-kit-state.
    """
    configured = os.environ.get("CHARACTER_KIT_STATE_DIR", "").strip()
    if configured:
        return Path(configured)
    data_root = Path("/data")
    if data_root.is_dir() and os.access(data_root, os.W_OK):
        return data_root / "character-kit-state"
    return APP_DIR / ".character-kit-state"


def enforce_licence_gate(
    pkg_dir: Path = APP_DIR,
    pkg_id: str = PKG_ID,
    state_dir: Optional[Path] = None,
    models: Optional[Sequence[str]] = None,
    mode: str = "install",
    model_id: Optional[str] = None,
    allow_template_placeholder: bool = False,
) -> str:
    """Runs licence_gate.py fail-closed before any model weight download.

    Uses mode='install' outside --dry-run so unaccepted licences stop with exit 6, and always
    rejects noncommercial, territory-limited, or unstated licences via validate_manifest_permissions.
    """
    validate_manifest_permissions(pkg_dir=pkg_dir, pkg_id=pkg_id)
    gate_path = resolve_licence_gate(pkg_dir)
    if models is not None:
        model_rows = list(models)
    else:
        effective_model = MODEL_ID if model_id is None else model_id
        model_rows = build_model_rows(
            model_id=effective_model,
            pkg_dir=pkg_dir,
            allow_template_placeholder=allow_template_placeholder,
        )

    with contextlib.ExitStack() as stack:
        if state_dir is not None:
            state_dir.mkdir(parents=True, exist_ok=True)
            state_path = state_dir
        elif mode == "--check":
            tmp_dir = stack.enter_context(tempfile.TemporaryDirectory(prefix="ck-hf-state-"))
            state_path = Path(tmp_dir)
        else:
            state_path = resolve_state_dir()
            state_path.mkdir(parents=True, exist_ok=True)

        cmd = [sys.executable, "-I", str(gate_path), str(pkg_dir), pkg_id, str(state_path), mode, "--"]
        cmd.extend(model_rows)
        proc = subprocess.run(
            cmd,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            check=False,
        )

    combined = redact_secrets((proc.stdout or "") + (proc.stderr or ""))
    if proc.returncode != 0:
        raise RuntimeError(
            f"Licence gate failed closed (exit {proc.returncode}): {combined.strip()}"
        )
    return combined.strip()


def validate_download_config(
    model_id: str,
    allow_patterns: Optional[Sequence[str]] = None,
) -> tuple[str, ...]:
    """Ensures nonempty model IDs specify bounded allow_patterns or explicit full-snapshot opt-in."""
    patterns = tuple(allow_patterns) if allow_patterns is not None else ALLOW_PATTERNS
    if model_id.strip() and not patterns and not ALLOW_FULL_SNAPSHOT:
        raise RuntimeError(
            "Specify allow_patterns (or CHARACTER_KIT_ALLOW_PATTERNS) before downloading weights "
            "so multi-variant repos do not exceed the 50 GB Space disk limit; set "
            "CHARACTER_KIT_ALLOW_FULL_SNAPSHOT=1 only for single-variant repos."
        )
    return patterns


def ensure_model_cached(
    model_id: str,
    cache_dir: Optional[str] = None,
    allow_patterns: Optional[Sequence[str]] = None,
    state_dir: Optional[Path] = None,
) -> Optional[str]:
    """Downloads bounded model weights on CPU outside @spaces.GPU after licence verification.

    Requires allow_patterns (or CHARACTER_KIT_ALLOW_PATTERNS) unless
    CHARACTER_KIT_ALLOW_FULL_SNAPSHOT=1 is explicitly set, so multi-variant Hub repositories do not
    exhaust the 50 GB Space disk limit. Reads only a dedicated read-only HF_TOKEN Space Secret.
    """
    clean_id = model_id.strip()
    if not clean_id:
        return None
    patterns = validate_download_config(clean_id, allow_patterns=allow_patterns)
    enforce_licence_gate(
        pkg_dir=APP_DIR,
        pkg_id=PKG_ID,
        state_dir=state_dir,
        mode="install",
        model_id=clean_id,
    )
    from huggingface_hub import snapshot_download  # type: ignore[import-not-found]

    token = os.environ.get("HF_TOKEN") or None
    local_path = snapshot_download(
        repo_id=clean_id,
        cache_dir=cache_dir,
        token=token,
        allow_patterns=list(patterns) if patterns else None,
    )
    return str(local_path)


@_gpu_decorator(duration=GPU_DURATION_SECONDS)
def run_inference(prompt: str) -> str:
    """Placeholder ZeroGPU inference handler overridden by each Creative Hero Agent Space."""
    clean_prompt = redact_secrets(prompt or "").strip()
    if not clean_prompt:
        return "Enter a prompt to run ZeroGPU inference."
    model_label = MODEL_ID or "base-template"
    return (
        f"[ZeroGPU template ready: {model_label}] "
        f"Received prompt ({len(clean_prompt)} chars)."
    )


def build_app() -> Any:
    """Constructs the Gradio 5 Blocks interface."""
    import gradio as gr  # type: ignore[import-not-found]

    with gr.Blocks(title=f"Character Kit ZeroGPU Space ({PKG_ID})") as demo:
        gr.Markdown(
            f"## Character Kit ZeroGPU Runtime\n"
            f"Package: `{PKG_ID}` | Model: `{MODEL_ID or 'unset'}` | "
            f"GPU duration: `{GPU_DURATION_SECONDS}s` | MCP server: `{MCP_SERVER_ENABLED}`"
        )
        prompt_in = gr.Textbox(label="Prompt", placeholder="Describe what to generate...")
        run_btn = gr.Button("Generate", variant="primary")
        output = gr.Textbox(label="Result", interactive=False)
        run_btn.click(fn=run_inference, inputs=prompt_in, outputs=output)
    return demo


def run_dry_run() -> Dict[str, Any]:
    """Runs fail-closed local checks without GPU or third-party packages."""
    blocked_weights = find_blocked_weight_files(APP_DIR)
    if blocked_weights:
        raise RuntimeError(
            f"Blocked model-weight files found in Space bundle: {', '.join(blocked_weights)}"
        )

    gate_output = enforce_licence_gate(
        pkg_dir=APP_DIR,
        pkg_id=PKG_ID,
        mode="--check",
        allow_template_placeholder=True,
    )
    patterns = validate_download_config(MODEL_ID)
    probe_token = "hf" + "_" + "DryRunProbeToken1234567890"
    sample_redacted = redact_secrets(
        f"env={os.environ.get('HF_TOKEN', '')} literal={probe_token}"
    )
    if os.environ.get("HF_TOKEN") and os.environ["HF_TOKEN"] in sample_redacted:
        raise RuntimeError("HF_TOKEN redaction self-check failed")
    if probe_token in sample_redacted:
        raise RuntimeError("HF token pattern redaction self-check failed")

    return {
        "ok": True,
        "packageId": PKG_ID,
        "sdk": "gradio",
        "hardware": "zero-a10g",
        "gpuDurationSeconds": GPU_DURATION_SECONDS,
        "mcpServer": MCP_SERVER_ENABLED,
        "modelConfigured": bool(MODEL_ID.strip()),
        "allowPatternsConfigured": bool(patterns) or ALLOW_FULL_SNAPSHOT,
        "hfTokenPresent": bool(os.environ.get("HF_TOKEN")),
        "blockedWeightFiles": blocked_weights,
        "licenceGatePassed": True,
        "licenceGateBytes": len(gate_output),
        "secretRedactionOk": True,
    }


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if "--dry-run" in args:
        report = run_dry_run()
        print(redact_secrets(json.dumps(report, indent=2)))
        return 0

    state_dir = resolve_state_dir()
    if MODEL_ID.strip():
        # Cache bounded weights on CPU outside @spaces.GPU after licence verification.
        ensure_model_cached(MODEL_ID, state_dir=state_dir)
    else:
        enforce_licence_gate(pkg_dir=APP_DIR, pkg_id=PKG_ID, state_dir=state_dir, mode="install")

    demo = build_app()
    demo.launch(mcp_server=MCP_SERVER_ENABLED)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(redact_secrets(f"ERROR: {exc}"), file=sys.stderr)
        raise SystemExit(1)
