# shellcheck shell=bash
# ComfyUI Base, Colorado Startups edition: the licence gate as a base stage.
# Source: build/edition/25-licences.sh in Colorado-Startups/character-kit. build/make_base.py copies it into
# base/lib/ and adds two calls to the source library; never edit the copy.
#   base_run      calls base_licences after the token check and before base_update_comfyui, so every package
#                 shows its model licences and downloads nothing until they are accepted
#   base_main     gains a `licences` form: show, ask and record, install nothing (crusoe/startup.sh's accept step)
# The gate itself is py/licence_gate.py. It reads licences.json beside the package script; this stage hands it
# the MODELS rows from memory, so it checks exactly what base_models is about to download.

base_licences(){ # every model licence shown and accepted before anything changes; exit 6 when one is not
  local mode="${1:-}" py="" rc=0 n=0
  if declare -p MODELS >/dev/null 2>&1; then n=${#MODELS[@]}; fi   # bash 3.2 and set -u: count only a declared array
  if [ "$n" -eq 0 ] && [ ! -f "$PKG_DIR/licences.json" ]; then return 0; fi   # nothing downloads, nothing to accept
  if [ -z "$mode" ]; then
    mode="install"
    if [ "${BASE_DRY:-0}" = "1" ]; then mode="--check"; fi
    if [ "${BASE_LATEST:-0}" = "1" ]; then mode="--latest"; fi
  fi
  case "${SYS_PY:-}" in /*) if [ -x "$SYS_PY" ]; then py="$SYS_PY"; fi ;; esac   # an if, never `[ ] && x`: errexit
  if [ -z "$py" ]; then py="$(command -v python3 || true)"; fi
  if [ -z "$py" ]; then
    err "no python3 on this machine, so the model licences cannot be shown: nothing installs"; exit 6
  fi
  "$py" -I "$BASE_DIR/py/licence_gate.py" "$PKG_DIR" "${PKG_ID:-base}" "$BASE_STATE" "$mode" -- ${MODELS[@]+"${MODELS[@]}"} || rc=$?
  case "$rc" in
    0) return 0 ;;
    6) exit 6 ;;                                                        # the gate printed why; nothing changed
    *) err "the licence gate failed (exit $rc), so nothing installs"; exit 6 ;;
  esac
}
