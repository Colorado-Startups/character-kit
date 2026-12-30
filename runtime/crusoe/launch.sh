#!/usr/bin/env bash
# Character Kit creative packages: the one command. Colorado Startups, Ltd., coloradostartups.org.
#
#   bash launcher/launch.sh                       create the VM, copy this package, ask for the licences, install
#   bash launcher/launch.sh --name <vm name>      reconnect to a VM this launcher made (after a stop, or a closed laptop)
#   bash launcher/launch.sh --help
#
# Runs on macOS, Linux and Windows (WSL) with bash, ssh, scp and the crusoe CLI (set up with `crusoe config init`).
# What it does, in order:
#   1. checks the crusoe CLI and its login, and your SSH key
#   2. picks the instance type from the package manifest (--type overrides it) and sizes the disk from the models.
#      When a model is gated on Hugging Face, it asks for your HF_TOKEN (or reads it from the environment) and checks
#      that the token can read every gated repo, before anything is created
#   3. creates the disk and the VM with crusoe/startup.sh as its startup script (crusoe/create-vm.sh), after you say yes
#   4. waits for ssh and for the VM to mount its /workspace disk, then sends the token over ssh into a mode 600 file on
#      that disk (never the VM's OS disk, never this computer), then copies the package zip with scp
#   5. shows each model licence at your terminal over `ssh -t` and records your answer (startup.sh accept)
#   6. starts the install on the VM, detached, and follows it until READY. If you close this terminal, the install
#      goes on; run this launcher again with --name to follow it
#   7. prints the ssh tunnel command, then the stop and delete commands
#
# It never stores your credentials. The crusoe CLI keeps its own login, ssh uses your own key, and the only file this
# launcher writes is a known-hosts file for the VM's ssh host key, beside this script (launcher/.known_hosts-<vm>).
FP_LAUNCH_LIB="${FP_LAUNCH_LIB:-0}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
ROOT="$(dirname "$HERE")"
# shellcheck source=crusoe-cli.sh
if [ -f "$HERE/crusoe-cli.sh" ]; then
  . "$HERE/crusoe-cli.sh"
else
  . "$ROOT/crusoe/crusoe-cli.sh"
fi

STATUS_FILE="${STATUS_FILE:-/var/lib/character-kit/status}"
LEGACY_STATUS_FILE="${LEGACY_STATUS_FILE:-}"
LOG_FILE="${LOG_FILE:-/var/log/fp-startup.log}"
WS="/workspace"                                   # the VM's persistent disk; crusoe/startup.sh mounts it
DROP="/var/tmp/fp-incoming"
POLL=15
PKG_ROOT="${PKG_ROOT:-$ROOT}"
ZIP_STAGE=""
REPACK_TMP=""

NAME=""; TYPE=""; LOCATION=""; DISK_SIZE=""; ZIP=""; KEYFILE=""; SSH_USER="ubuntu"; UPDATE=0
IDS=""; BUNDLE=""; STEM=""
CREATED=0; HINTED=0
IP=""; KNOWN=""; SSH_OPTS=()
TOKEN_SENT=0; TOKEN_WAIT_SAID=0
NEED_HF_TOKEN=0; HF_UNCHECKED=0

usage(){
  cat <<EOF
usage: bash launcher/launch.sh [--name VM] [--type TYPE] [--location LOC] [--disk-size SIZE]
                              [--zip PATH] [--keyfile PATH] [--user USER] [--update]
  --name       the VM name (default fp-<package>); an existing VM of that name is reused, never recreated
  --type       a Crusoe instance type (default: the package manifest's gpu.crusoe_type)
  --location   default: the first location Crusoe lists for the type
  --disk-size  default: the package's model bytes, plus room for the toolchain (for example 300GiB)
  --zip        the package zip to copy (default: the zip this folder came from, found beside it)
  --keyfile    your SSH public key (default ~/.ssh/id_ed25519.pub, then ~/.ssh/id_rsa.pub)
  --user       the VM's ssh user (default ubuntu, Crusoe's curated Ubuntu image)
  --update     copy the zip again to a VM that already has one (a newer version of this package)
EOF
}

say(){ printf '%s\n' "$*"; }
step(){ printf '\n== %s ==\n' "$*"; }

fp_valid_abs_path(){
  case "$1" in /*) ;; *) return 1 ;; esac
  case "$1" in *[!A-Za-z0-9._/-]*|*/..|*/../*) return 1 ;; *) return 0 ;; esac
}

is_iso_ts(){
  case "$1" in
    [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]Z) return 0 ;;
    *) return 1 ;;
  esac
}

pick_latest_status(){ # pick_latest_status <current_line> <alt_line>
  local cur="${1:-}" alt="${2:-}" cts ats newest
  [ -n "$cur" ] || { printf '%s\n' "$alt"; return 0; }
  [ -n "$alt" ] || { printf '%s\n' "$cur"; return 0; }
  cts="${cur%% *}"
  ats="${alt%% *}"
  if is_iso_ts "$cts" && is_iso_ts "$ats"; then
    if [ "$cts" = "$ats" ]; then
      printf '%s\n' "$cur"
      return 0
    fi
    newest="$(printf '%s\n%s\n' "$cts" "$ats" | LC_ALL=C sort | tail -n 1)"
    if [ "$newest" = "$ats" ]; then
      printf '%s\n' "$alt"
    else
      printf '%s\n' "$cur"
    fi
  elif is_iso_ts "$ats"; then
    printf '%s\n' "$alt"
  else
    printf '%s\n' "$cur"
  fi
}

# ---- the package: ids, instance type, disk size, zip --------------------------------------------------------------
manifest_value(){ # manifest_value <manifest.json> <key>: a string or number value, from flat grep (no jq, no python)
  tr -d '\n\r\t' < "$1" | sed 's/": */":/g' | grep -o "\"$2\":\(\"[^\"]*\"\|[0-9.]*\)" | head -1 | cut -d: -f2- | tr -d '"'
}

discover_packages(){ # discover_packages <root_dir>: sets IDS, BUNDLE, STEM
  local root="${1:-$PKG_ROOT}" d id count=0 first=""
  IDS=""
  for d in "$root"/packages/*/; do
    [ -d "$d" ] || continue
    id="$(basename "$d")"
    if [ -f "$d/$id-script.sh" ] && [ -f "$d/manifest.json" ]; then
      IDS="$IDS $id"
      count=$((count + 1))
      [ -n "$first" ] || first="$id"
    fi
  done
  IDS="${IDS# }"
  [ -n "$IDS" ] || fp_die "no package in $root/packages: run this from an unzipped creative package"
  if [ "$count" = 1 ]; then BUNDLE="$first"; else BUNDLE="founder-starter"; fi
  STEM="$BUNDLE-crusoe"
}

pick_type(){ # the manifest type with the largest min_vram_gb across the packages here
  local best="" bestv=-1 id t v
  for id in $IDS; do
    t="$(manifest_value "$PKG_ROOT/packages/$id/manifest.json" crusoe_type)"
    v="$(manifest_value "$PKG_ROOT/packages/$id/manifest.json" min_vram_gb)"
    [ -n "$t" ] || continue
    if awk -v a="${v:-0}" -v b="$bestv" 'BEGIN{exit !(a > b)}'; then best="$t"; bestv="${v:-0}"; fi
  done
  echo "$best"
}

price_note(){ # "US$1.50 per GPU-hour, per <source>" for the chosen type, when a manifest states it with its source
  local id t h s
  for id in $IDS; do
    t="$(manifest_value "$PKG_ROOT/packages/$id/manifest.json" crusoe_type)"
    h="$(manifest_value "$PKG_ROOT/packages/$id/manifest.json" hourly_usd)"
    s="$(manifest_value "$PKG_ROOT/packages/$id/manifest.json" price_source)"
    if [ "$t" = "$TYPE" ] && [ -n "$h" ] && [ -n "$s" ]; then printf 'US$%.2f per GPU-hour, per %s\n' "$h" "$s"; return; fi
  done
  echo "see the package handbook for its hourly price"
}

model_gib(){ # the sum of every MODELS row's bytes (field 6), in GiB, rounded up
  local id
  for id in $IDS; do
    awk '/^MODELS=\(/{on=1; next} on && /^\)/{on=0} on && /^[[:space:]]*"/{n=split($0, f, "|"); if (n >= 6) print f[6]}' \
      "$PKG_ROOT/packages/$id/$id-script.sh"
  done | awk '{s += $1} END{g = s / 1073741824; printf "%d\n", (g == int(g)) ? g : int(g) + 1}'
}

disk_size(){ # models plus 20% and 80 GiB for the venv, ComfyUI, packs and caches; rounded up to 50 GiB, at least 150
  local m="${1:-$(model_gib)}"
  awk -v m="$m" 'BEGIN{if (m < 0) m = 0; g = int((m * 6 + 400 + 249) / 250) * 50; if (g < 150) g = 150; printf "%dGiB\n", g}'
}

hf_rows(){ # "repo url" for every Hugging Face MODELS row of the packages here (resolve URLs and hf:// snapshots)
  local id
  for id in $IDS; do
    awk '/^MODELS=\(/{on=1; next} on && /^\)/{on=0} on && /^[[:space:]]*"/{n=split($0, f, "|"); if (n >= 5) print f[5]}' \
      "$PKG_ROOT/packages/$id/$id-script.sh"
  done | sed -nE 's#^https://huggingface\.co/([^/]+/[^/]+)/resolve/.*#\1 &#p; s#^hf://([^/]+/[^/|]+).*#\1 https://huggingface.co/\1/resolve/main/.gitattributes#p' | sort -u
}

hf_check_gated(){ # stop before a VM exists when a gated repo cannot be read with the buyer's HF_TOKEN (decision 28)
  local repo url gated code gated_repos="" seen=" "
  while read -r repo url; do
    case "$seen" in *" $repo "*) continue ;; esac
    seen="$seen$repo "
    gated="$(curl -fsS --max-time 20 "https://huggingface.co/api/models/$repo" 2>/dev/null | tr -d ' \n' | grep -o '"gated":[^,}]*' | head -1 | cut -d: -f2 | tr -d '"')" \
      || gated="unknown"
    case "$gated" in
      false) ;;
      ""|unknown) say "  could not ask the Hugging Face API about $repo"; HF_UNCHECKED=1 ;;
      *) gated_repos="$gated_repos $repo|$url" ;;
    esac
  done < <(hf_rows)
  [ -n "$gated_repos" ] || return 0
  say "  gated on Hugging Face (its publisher must approve your account first):$(for g in $gated_repos; do printf ' %s' "${g%%|*}"; done)"
  if [ -z "${HF_TOKEN:-}" ]; then
    printf '  Paste a Hugging Face read token from the approved account (not shown, not stored here): '
    read -rs HF_TOKEN; echo
  fi
  [ -n "$HF_TOKEN" ] || fp_die "a gated model needs HF_TOKEN. Request access on the model page, make a read token at huggingface.co/settings/tokens, then run this again. Nothing was created."
  for g in $gated_repos; do
    url="${g#*|}"
    code="$(printf 'Authorization: Bearer %s\n' "$HF_TOKEN" | curl -sS -o /dev/null -I --max-time 30 -H @- -w '%{http_code}' "$url" 2>/dev/null || true)"
    case "$code" in
      200|302|307) say "  ${g%%|*}: your token can read it" ;;
      *) fp_die "your HF_TOKEN cannot read ${g%%|*} (HTTP ${code:-no answer}). Request access at https://huggingface.co/${g%%|*} and wait for the publisher's approval, then run this again. Nothing was created." ;;
    esac
  done
  NEED_HF_TOKEN=1
}

send_hf_token(){ # the token into the base's own tokens file on the VM's /workspace disk, over ssh stdin (never argv,
  # never stored on this computer). The VM checks that /workspace is a mount point in the same command that writes:
  # a token written to the bare folder would land on the VM's OS disk, hidden under the mount. Exit 3 means "not
  # mounted yet, nothing written"; the status loop tries again on its next poll. The file and its .new are mode 600.
  local d="$WS/comfy-base/state" f="$WS/comfy-base/state/tokens.env" rc=0
  printf 'HF_TOKEN=%s\n' "$HF_TOKEN" | vm "sudo sh -c 'mountpoint -q $WS || exit 3; umask 077; mkdir -p $d && chmod 700 $d && { grep -v ^HF_TOKEN= $f 2>/dev/null; cat; } > $f.new && chmod 600 $f.new && mv -f $f.new $f'" || rc=$?
  if [ "$rc" = 0 ]; then say "  HF_TOKEN stored on the VM's /workspace disk, in $f (mode 600)"; fi
  return "$rc"
}

token_step(){ # once /workspace is mounted, the token goes to the VM; TOKEN_SENT=1 when it is there (or not needed)
  local rc=0
  if [ "${NEED_HF_TOKEN:-0}" != 1 ] || [ "$TOKEN_SENT" = 1 ]; then return 0; fi
  case "$1" in MOUNTING|DRIVER|TOOLCHAIN) return 0 ;; esac   # the disk may not be mounted yet, or the VM reboots soon
  send_hf_token || rc=$?
  case "$rc" in
    0) TOKEN_SENT=1 ;;
    3) if [ "$TOKEN_WAIT_SAID" = 0 ]; then say "  /workspace is not mounted yet, so HF_TOKEN waits: it is stored only on that disk"; TOKEN_WAIT_SAID=1; fi ;;
    255) say "  (ssh did not answer while storing HF_TOKEN; trying again on the next check)" ;;
    *) fp_die "could not store HF_TOKEN on the VM (exit $rc)" ;;
  esac
}

gated_step(){ # decision 28: every gated repo checked with the buyer's token, on a new VM and on a reconnect
  step "Gated models"
  hf_check_gated
  [ "${HF_UNCHECKED:-0}" = 0 ] || say "  (the Hugging Face API did not answer for every repo; a gated one would stop the install on the VM)"
  [ "${NEED_HF_TOKEN:-0}" = 1 ] || say "  none: every Hugging Face repo here is public"
}

inspect_zip(){ # inspect_zip <zip_path> <stage_dir>: validates archive & extracts package metadata only; prints top dir
  local zip_path="$1" stage_dir="$2"
  [ -f "$zip_path" ] || return 1
  if command -v python3 >/dev/null 2>&1; then
    python3 - "$zip_path" "$stage_dir" <<'PY'
import os, re, shutil, stat, sys, zipfile

zip_path, stage_dir = sys.argv[1], sys.argv[2]
top_re = re.compile(r"^[a-z0-9][a-z0-9-]*-crusoe$")
id_re = re.compile(r"^[A-Za-z0-9_-]+$")
drive_re = re.compile(r"^[A-Za-z]:")

try:
    with zipfile.ZipFile(zip_path, "r") as z:
        if z.testzip() is not None:
            sys.exit(1)
        tops = set()
        entries = []
        for info in z.infolist():
            name = info.filename
            if not name or name.startswith("/") or "\\" in name or drive_re.match(name):
                sys.exit(1)
            parts = name.split("/")
            if ".." in parts:
                sys.exit(1)
            if parts[0] == "__MACOSX":
                continue
            non_empty = [p for p in parts if p]
            if not non_empty:
                continue
            tops.add(non_empty[0])
            entries.append((info, non_empty))
        if len(tops) != 1:
            sys.exit(1)
        top = next(iter(tops))
        if not top_re.match(top):
            sys.exit(1)
        has_base = False
        has_base_script = False
        seen_pkg_ids = set()
        pkg_manifests = {}
        pkg_scripts = {}
        for info, parts in entries:
            is_dir = info.is_dir()
            is_symlink = stat.S_ISLNK(info.external_attr >> 16)
            if len(parts) >= 3 and parts[1] == "packages" and (len(parts) >= 4 or is_dir):
                pkg_id = parts[2]
                if not id_re.match(pkg_id):
                    sys.exit(1)
                seen_pkg_ids.add(pkg_id)
            if is_dir:
                continue
            if len(parts) == 3 and parts[1] == "base" and parts[2] == "base.sh":
                if is_symlink:
                    sys.exit(1)
                has_base = True
            elif len(parts) == 3 and parts[1] == "base" and parts[2] == "comfyui-base-script.sh":
                if is_symlink:
                    sys.exit(1)
                has_base_script = True
            elif len(parts) == 4 and parts[1] == "packages" and id_re.match(parts[2]):
                pkg_id, fname = parts[2], parts[3]
                if fname == "manifest.json":
                    if is_symlink:
                        sys.exit(1)
                    pkg_manifests[pkg_id] = info
                elif fname == pkg_id + "-script.sh":
                    if is_symlink:
                        sys.exit(1)
                    pkg_scripts[pkg_id] = info
        if not has_base or not has_base_script or not seen_pkg_ids:
            sys.exit(1)
        if seen_pkg_ids != set(pkg_manifests) or seen_pkg_ids != set(pkg_scripts):
            sys.exit(1)
        for pkg_id in sorted(seen_pkg_ids):
            dest_dir = os.path.join(stage_dir, top, "packages", pkg_id)
            os.makedirs(dest_dir, exist_ok=True)
            for fname, info in (("manifest.json", pkg_manifests[pkg_id]), (pkg_id + "-script.sh", pkg_scripts[pkg_id])):
                out_path = os.path.join(dest_dir, fname)
                with z.open(info, "r") as src, open(out_path, "wb") as dst:
                    shutil.copyfileobj(src, dst)
        print(top)
except Exception:
    sys.exit(1)
PY
    return $?
  elif command -v unzip >/dev/null 2>&1; then
    unzip -tqq "$zip_path" >/dev/null 2>&1 || return 1
    local listed zinfo entry mode line_no=0 total_lines=0 top="" has_base=0 has_base_script=0
    local rest pkg_id fname seen_ids=" " manifests=" " scripts=" " bad_mode=0
    local meta_files=()
    local modes=()
    listed="$(unzip -Z1 "$zip_path" 2>/dev/null)" || return 1
    zinfo="$(unzip -Z "$zip_path" 2>/dev/null)" || return 1
    total_lines="$(printf '%s\n' "$zinfo" | wc -l | tr -d ' ')"
    while IFS= read -r zline; do
      line_no=$((line_no + 1))
      if [ "$line_no" -le 2 ] || [ "$line_no" -ge "$total_lines" ]; then continue; fi
      mode="${zline%% *}"
      modes+=("$mode")
    done <<< "$zinfo"
    local idx=0 is_dir=0
    while IFS= read -r entry; do
      [ -n "$entry" ] || continue
      mode="${modes[$idx]:-}"
      idx=$((idx + 1))
      case "$entry" in
        /*|*\\*|[A-Za-z]:*|..|../*|*/..|*/../*) return 1 ;;
        __MACOSX|__MACOSX/*) continue ;;
      esac
      is_dir=0
      case "$entry" in */) is_dir=1 ;; esac
      case "$mode" in d*) is_dir=1 ;; esac
      local trimmed="${entry%/}"
      [ -n "$trimmed" ] || continue
      local e_top="${trimmed%%/*}"
      if [ -z "$top" ]; then top="$e_top"; elif [ "$top" != "$e_top" ]; then return 1; fi
      case "$top" in -*|""|*[!a-z0-9-]*) return 1 ;; *-crusoe) ;; *) return 1 ;; esac
      case "$trimmed" in
        "$top"/packages/*)
          rest="${trimmed#"$top"/packages/}"
          if [ "$is_dir" = 1 ] || case "$rest" in */*) true ;; *) false ;; esac; then
            pkg_id="${rest%%/*}"
            [ -n "$pkg_id" ] || return 1
            case "$pkg_id" in *[!A-Za-z0-9_-]*) return 1 ;; esac
            case "$seen_ids" in *" $pkg_id "*) ;; *) seen_ids="$seen_ids$pkg_id " ;; esac
          fi
          ;;
      esac
      if [ "$is_dir" = 1 ]; then continue; fi
      if [ "$entry" = "$top/base/base.sh" ]; then
        case "$mode" in l*|d*|"") bad_mode=1 ;; esac
        has_base=1
      elif [ "$entry" = "$top/base/comfyui-base-script.sh" ]; then
        case "$mode" in l*|d*|"") bad_mode=1 ;; esac
        has_base_script=1
      fi
      case "$entry" in
        "$top"/packages/*/*)
          rest="${entry#"$top"/packages/}"
          pkg_id="${rest%%/*}"
          fname="${rest#*/}"
          case "$fname" in */*) continue ;; esac
          case "$pkg_id" in ""|*[!A-Za-z0-9_-]*) return 1 ;; esac
          if [ "$fname" = "manifest.json" ]; then
            case "$mode" in l*|d*|"") bad_mode=1 ;; esac
            manifests="$manifests$pkg_id "
            meta_files+=("$entry")
          elif [ "$fname" = "$pkg_id-script.sh" ]; then
            case "$mode" in l*|d*|"") bad_mode=1 ;; esac
            scripts="$scripts$pkg_id "
            meta_files+=("$entry")
          fi
          ;;
      esac
    done <<< "$listed"
    [ "$bad_mode" = 0 ] && [ -n "$top" ] && [ "$has_base" = 1 ] && [ "$has_base_script" = 1 ] || return 1
    local trimmed_ids="${seen_ids# }"
    [ -n "$trimmed_ids" ] || return 1
    for pkg_id in $trimmed_ids; do
      case "$manifests" in *" $pkg_id "*) ;; *) return 1 ;; esac
      case "$scripts" in *" $pkg_id "*) ;; *) return 1 ;; esac
    done
    unzip -qq -o "$zip_path" -d "$stage_dir" "${meta_files[@]}" >/dev/null 2>&1 || return 1
    for pkg_id in $trimmed_ids; do
      local m="$stage_dir/$top/packages/$pkg_id/manifest.json"
      local s="$stage_dir/$top/packages/$pkg_id/$pkg_id-script.sh"
      [ -f "$m" ] && [ ! -L "$m" ] && [ -f "$s" ] && [ ! -L "$s" ] || return 1
    done
    printf '%s\n' "$top"
    return 0
  else
    return 1
  fi
}

find_zip(){
  local c
  for c in "${ROOT}.zip" "$(dirname "$ROOT")/$STEM.zip" "$PWD/$STEM.zip" "$HOME/Downloads/$STEM.zip"; do
    if [ -f "$c" ]; then echo "$c"; return 0; fi
  done
  return 1
}

repack(){ # some browsers unzip a download and bin the zip; rebuild one from this folder, under its canonical name
  local tmp="${1:-$(mktemp -d)}"
  ln -s "$ROOT" "$tmp/$STEM"
  if command -v zip >/dev/null 2>&1; then
    (cd "$tmp" && zip -qr -X "$tmp/$STEM.zip" "$STEM" -x '*/.DS_Store' '*/.known_hosts-*') || return 1
  elif command -v python3 >/dev/null 2>&1; then
    python3 - "$tmp" "$STEM" <<'PY' || return 1
import os, sys, zipfile
tmp, stem = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(os.path.join(tmp, stem + ".zip"), "w", zipfile.ZIP_DEFLATED) as z:
    for d, dirs, files in os.walk(os.path.join(tmp, stem), followlinks=True):
        for f in sorted(files):
            if f == ".DS_Store" or f.startswith(".known_hosts-"):
                continue
            p = os.path.join(d, f)
            z.write(p, os.path.relpath(p, tmp))
PY
  else
    return 1
  fi
  echo "$tmp/$STEM.zip"
}

# ---- ssh -----------------------------------------------------------------------------------------------------------
ssh_setup(){
  KNOWN="$HERE/.known_hosts-$NAME"
  SSH_OPTS=(-o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=30 -o StrictHostKeyChecking=accept-new
            -o UserKnownHostsFile="$KNOWN" -o LogLevel=ERROR)
  if [ -f "${KEYFILE%.pub}" ]; then SSH_OPTS+=(-i "${KEYFILE%.pub}"); fi
}
vm(){ ssh "${SSH_OPTS[@]}" "$SSH_USER@$IP" "$@"; }
remote_status(){
  fp_valid_abs_path "$STATUS_FILE" || return 1
  fp_valid_abs_path "$LOG_FILE" || return 1
  if [ -n "$LEGACY_STATUS_FILE" ]; then fp_valid_abs_path "$LEGACY_STATUS_FILE" || return 1; fi
  local cmd raw cur="" leg="" logline="" best line
  cmd="tail -n 1 '$STATUS_FILE' 2>/dev/null | sed 's/^/CUR /' || true;"
  if [ -n "$LEGACY_STATUS_FILE" ]; then
    cmd="$cmd tail -n 1 '$LEGACY_STATUS_FILE' 2>/dev/null | sed 's/^/LEG /' || true;"
  fi
  cmd="$cmd { cat '$LOG_FILE' 2>/dev/null || sudo -n cat '$LOG_FILE' 2>/dev/null || true; } | awk '/^[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]Z startup: (MOUNTING|DRIVER|TOOLCHAIN|WAITING-ZIP|EXTRACTING|BASE|PACKAGE|WAITING-LICENCES|BOOTING|READY|STOPPED) / { sub(/ startup: /, \" \"); last = \$0 } END { if (last != \"\") print \"LOG \" last }'"
  raw="$(vm "$cmd" </dev/null 2>/dev/null)" || return 0
  while IFS= read -r line; do
    case "$line" in
      "CUR "*) cur="${line#CUR }" ;;
      "LEG "*) leg="${line#LEG }" ;;
      "LOG "*) logline="${line#LOG }" ;;
    esac
  done <<< "$raw"
  best="$(pick_latest_status "$cur" "$leg")"
  pick_latest_status "$best" "$logline"
}

ROOT_STARTUP="/root/fp-startup/startup.sh"; STARTUP_READY=0
local_sha256(){ if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; else shasum -a 256 "$1"; fi | awk '{print $1}'; }
ensure_startup(){ # root runs startup.sh only from a root-owned 0700 folder, after checking it is this launcher's copy
  [ "$STARTUP_READY" = 1 ] && return 0
  local sha; sha="$(local_sha256 "$ROOT/crusoe/startup.sh")"
  vm "mkdir -p $DROP" </dev/null || return 1
  scp -q "${SSH_OPTS[@]}" "$ROOT/crusoe/startup.sh" "$SSH_USER@$IP:$DROP/startup.sh" || return 1
  vm "sudo sh -c 'install -d -m 700 -o root -g root ${ROOT_STARTUP%/*} && install -m 700 -o root -g root $DROP/startup.sh $ROOT_STARTUP.new && echo \"$sha  $ROOT_STARTUP.new\" | sha256sum -c --status && mv -f $ROOT_STARTUP.new $ROOT_STARTUP'" </dev/null \
    || { say "  !! the startup script on the VM did not match this launcher's copy (sha256 $sha); not running it"; return 1; }
  STARTUP_READY=1
}

kick(){ # start one detached run of startup.sh on the VM; it waits its turn behind any run already working
  ensure_startup || return 1
  vm "sudo systemd-run --quiet --collect --unit fp-run-\$(date +%s) bash $ROOT_STARTUP" </dev/null >/dev/null 2>&1 \
    || say "  (could not start a run; the VM's own boot run carries on)"
}

copy_zip(){
  step "Copying $(basename "$ZIP") to the VM"
  vm "mkdir -p $DROP" </dev/null || return 1
  scp -q "${SSH_OPTS[@]}" "$ZIP" "$SSH_USER@$IP:$DROP/$STEM.zip.part" || return 1
  vm "mv -f $DROP/$STEM.zip.part $DROP/$STEM.zip" </dev/null || return 1
  say "  copied; the VM extracts it and installs ComfyUI Base"
}

accept_licences(){ # 0 accepted, 3 not extracted yet (try again), anything else: refused or failed
  local rc=0
  step "Model licences"
  say "  Read each licence below. Type accept to install, or anything else to stop. Nothing downloads before you answer."
  ensure_startup || return 1
  ssh -t "${SSH_OPTS[@]}" "$SSH_USER@$IP" "sudo bash $ROOT_STARTUP accept" || rc=$?
  return "$rc"
}

here(){ # a path as the buyer should type it: relative when they run from this folder, quoted when it has spaces
  case "$1" in "$PWD"/*) printf '%q' "${1#"$PWD"/}" ;; *) printf '%q' "$1" ;; esac
}

print_finish(){
  local ip="$1" idopt="" stop del launch
  if [ -f "${KEYFILE%.pub}" ]; then idopt=" -i $(printf '%q' "${KEYFILE%.pub}")"; fi
  stop="$(here "$ROOT/crusoe/stop-vm.sh")"; del="$(here "$ROOT/crusoe/delete-vm.sh")"; launch="$(here "$ROOT/launcher/launch.sh")"
  cat <<EOF

== READY ==
Open the tunnel (keep this running while you work), then open http://localhost:8188 in your browser:
  ssh -N -L 127.0.0.1:8188:127.0.0.1:8188$idopt -o UserKnownHostsFile=$(printf '%q' "$KNOWN") $SSH_USER@$ip

The guide for each package is packages/<id>/handbook.md in this folder.

Models, workflows and outputs live on the persistent disk at /workspace and survive a stop. While the VM is
stopped, the GPU stops billing, but the OS disk and the /workspace disk keep billing at US$0.08 per GiB-month
(crusoe.ai/cloud/pricing, read 2026-10-18). To stop all billing, delete the VM, its OS disk and the /workspace disk:
  stop:    bash $stop $NAME
  start:   crusoe compute vms start $NAME, then bash $launch --name $NAME
  delete:  bash $del $NAME      (the VM and its disk, after you type the VM name)
Then confirm no disk is left (each one keeps billing): crusoe storage disks list
EOF
}

on_exit(){ # anything created and then a stop: say what bills and how to delete it
  local rc=$?
  if [ -n "${ZIP_STAGE:-}" ]; then rm -rf "$ZIP_STAGE"; fi
  if [ -n "${REPACK_TMP:-}" ]; then rm -rf "$REPACK_TMP"; fi
  if [ "$rc" != 0 ] && [ "$CREATED" = 1 ] && [ "$HINTED" = 0 ] && [ -n "$NAME" ]; then
    printf '\nThe VM %s or its disk may exist now, and they bill until you delete them:\n  delete:  bash %s %s\n' \
      "$NAME" "$(here "$ROOT/crusoe/delete-vm.sh")" "$NAME"
  fi
}

on_interrupt(){
  printf '\n\nStopped following. Anything already started on the VM keeps going, and the VM keeps billing.\n'
  if [ -n "$NAME" ]; then
    printf '  follow it again:  bash launcher/launch.sh --name %s\n  stop:  bash crusoe/stop-vm.sh %s\n  delete:  bash crusoe/delete-vm.sh %s\n' "$NAME" "$NAME" "$NAME"
  fi
  HINTED=1; exit 130
}

main(){
  set -Euo pipefail
  trap on_exit EXIT
  trap on_interrupt INT

  while [ $# -gt 0 ]; do
    case "$1" in
      --name) NAME="${2:-}"; shift 2 ;;
      --type) TYPE="${2:-}"; shift 2 ;;
      --location) LOCATION="${2:-}"; shift 2 ;;
      --disk-size) DISK_SIZE="${2:-}"; shift 2 ;;
      --zip) ZIP="${2:-}"; shift 2 ;;
      --keyfile) KEYFILE="${2:-}"; shift 2 ;;
      --user) SSH_USER="${2:-}"; shift 2 ;;
      --update) UPDATE=1; shift ;;
      -h|--help) usage; exit 0 ;;
      *) usage >&2; exit 2 ;;
    esac
  done

  fp_valid_abs_path "$STATUS_FILE" || fp_die "STATUS_FILE must be a safe absolute path"
  fp_valid_abs_path "$LOG_FILE" || fp_die "LOG_FILE must be a safe absolute path"
  if [ -n "$LEGACY_STATUS_FILE" ]; then
    fp_valid_abs_path "$LEGACY_STATUS_FILE" || fp_die "LEGACY_STATUS_FILE must be a safe absolute path"
  fi

  # ---- 1. preflight ----------------------------------------------------------------------------------------------------
  step "Checking this computer"
  for tool in ssh scp awk sed grep; do command -v "$tool" >/dev/null 2>&1 || fp_die "$tool is not installed"; done
  fp_need_crusoe
  say "  crusoe CLI: set up"
  if [ -z "$KEYFILE" ]; then
    for k in "$HOME/.ssh/id_ed25519.pub" "$HOME/.ssh/id_rsa.pub"; do [ -f "$k" ] && { KEYFILE="$k"; break; }; done
  fi
  [ -n "$KEYFILE" ] && [ -f "$KEYFILE" ] || fp_die "no SSH public key found. Make one with: ssh-keygen -t ed25519   (then run this again)"
  say "  SSH key: $KEYFILE"
  [ -t 0 ] || fp_die "run this in a terminal: it asks you to confirm the VM and to accept the model licences"

  # ---- 1b. resolve and inspect the package archive before planning -----------------------------------------------------
  local zip_top=""
  if [ -n "$ZIP" ]; then
    [ -f "$ZIP" ] || fp_die "no zip at $ZIP"
    ZIP_STAGE="$(mktemp -d)"
    zip_top="$(inspect_zip "$ZIP" "$ZIP_STAGE")" || fp_die "invalid package zip: $ZIP"
    PKG_ROOT="$ZIP_STAGE/$zip_top"
    discover_packages "$PKG_ROOT"
    [ "$zip_top" = "$STEM" ] || fp_die "zip $ZIP top folder ($zip_top) does not match its packages ($STEM)"
  else
    PKG_ROOT="$ROOT"
    discover_packages "$PKG_ROOT"
    ZIP="$(find_zip || true)"
    if [ -n "$ZIP" ]; then
      ZIP_STAGE="$(mktemp -d)"
      zip_top="$(inspect_zip "$ZIP" "$ZIP_STAGE")" || fp_die "invalid package zip: $ZIP"
      PKG_ROOT="$ZIP_STAGE/$zip_top"
      discover_packages "$PKG_ROOT"
      [ "$zip_top" = "$STEM" ] || fp_die "zip $ZIP top folder ($zip_top) does not match its packages ($STEM)"
    fi
  fi

  # ---- 2. the plan -----------------------------------------------------------------------------------------------------
  NAME="${NAME:-fp-$BUNDLE}"
  fp_valid_name "$NAME" || fp_die "--name must be letters, digits, _ and - only"
  ssh_setup
  local REUSE=0 st yes
  case "$(fp_vm_status "$NAME")" in
    present) REUSE=1 ;; absent) ;;
    *) FP_DIE_CODE=3 fp_die "the crusoe CLI could not list your VMs, so nothing was created. Check crusoe compute vms list, then run this again." ;;
  esac

  if [ "$REUSE" = 1 ]; then
    step "Reconnecting to $NAME"
    st="$(fp_vm_state "$NAME")"
    say "  Crusoe reports the VM as: ${st:-unknown}"
    case "$st" in *STOP*|*stop*|*SHUT*|*shut*) say "  It is stopped. Start it first: crusoe compute vms start $NAME"; exit 1 ;; esac
    gated_step
  else
    TYPE="${TYPE:-$(pick_type)}"
    [ -n "$TYPE" ] || fp_die "the package manifest names no instance type; pass --type (crusoe compute vms types)"
    LOCATION="${LOCATION:-$(fp_default_location "$TYPE")}"
    [ -n "$LOCATION" ] || fp_die "no default location for $TYPE; pass --location (crusoe locations list)"
    DISK_SIZE="${DISK_SIZE:-$(disk_size)}"
    step "The plan"
    say "  package:   $IDS"
    say "  VM:        $NAME, $TYPE in $LOCATION ($(price_note))"
    say "  disk:      $NAME-workspace, $DISK_SIZE, persistent, US\$0.08 per GiB-month (crusoe.ai/cloud/pricing, read 2026-10-18)"
    say "  The GPU bills from the moment the VM runs until you stop it. The OS disk and the /workspace disk bill until you delete them."
    gated_step
    printf '  Create this VM and disk in your Crusoe account? Type yes: '
    read -r yes
    [ "$yes" = "yes" ] || { say "  Nothing created."; exit 1; }
  fi

  if [ -z "$ZIP" ]; then
    say "  The zip this folder came from is not beside it; making one from this folder."
    REPACK_TMP="$(mktemp -d)"
    ZIP="$(repack "$REPACK_TMP")" || fp_die "could not make a zip (install zip, or pass --zip <path to $STEM.zip>)"
  fi
  [ -f "$ZIP" ] || fp_die "no zip at $ZIP"
  say "  package zip: $ZIP"

  # ---- 3. create ---------------------------------------------------------------------------------------------------------
  if [ "$REUSE" = 0 ]; then
    step "Creating the disk and the VM"
    rm -f "$KNOWN"                                  # a new VM has a new host key, even at a recycled IP
    CREATED=1
    NAME="$NAME" TYPE="$TYPE" LOCATION="$LOCATION" DISK_SIZE="$DISK_SIZE" KEYFILE="$KEYFILE" \
      STARTUP="$ROOT/crusoe/startup.sh" bash "$ROOT/crusoe/create-vm.sh" || fp_die "the VM was not created (see above)"
  fi

  # ---- 4. address and ssh ------------------------------------------------------------------------------------------------
  step "Waiting for the VM's address and ssh"
  local waited=0
  while :; do
    IP="$(fp_vm_ip "$NAME")"
    [ -n "$IP" ] && break
    [ "$waited" -ge 600 ] && fp_die "no public IP after 10 minutes; check the VM in the Crusoe console"
    sleep 10; waited=$((waited + 10))
  done
  say "  public IP: $IP"
  waited=0
  until vm true </dev/null >/dev/null 2>&1; do
    [ "$waited" -ge 900 ] && fp_die "ssh to $SSH_USER@$IP did not answer within 15 minutes"
    sleep 10; waited=$((waited + 10))
  done
  say "  ssh answers"

  # ---- 5 and 6. the status loop: copy, accept, install, follow --------------------------------------------------------
  step "Setting up the VM (the first boot installs the NVIDIA driver and the CUDA toolkit when the image lacks them)"
  local copied=0 accepted=0 kicked_after_accept=0 last="" lost=0 restarted=0 stale="" stale_polls=0 line msg rc=0
  TOKEN_SENT=0; TOKEN_WAIT_SAID=0
  while :; do
    line="$(remote_status)"
    if [ -z "$line" ]; then
      lost=$((lost + 1))
      [ "$lost" = 4 ] && say "  (no answer from the VM yet; a driver install reboots it once. Still waiting.)"
      [ "$lost" -ge 160 ] && fp_die "the VM gave no status for 40 minutes; read its log: ssh $SSH_USER@$IP sudo tail -50 $LOG_FILE"
      sleep "$POLL"; continue
    fi
    lost=0
    if [ -n "$stale" ] && [ "$line" = "$stale" ] && [ "$stale_polls" -lt 12 ]; then stale_polls=$((stale_polls + 1)); sleep "$POLL"; continue; fi
    stale=""
    st="$(printf '%s\n' "$line" | awk '{print $2}')"
    msg="$(printf '%s\n' "$line" | cut -d' ' -f3-)"
    if [ "$line" != "$last" ]; then say "  [$(printf '%s' "$line" | cut -c12-16) UTC] $st: $msg"; last="$line"; fi
    token_step "$st"                                 # the zip goes over only once the token is on /workspace (when needed)
    if [ "$UPDATE" = 1 ] && [ "$copied" = 0 ]; then
      if [ "$TOKEN_SENT" = 1 ] || [ "${NEED_HF_TOKEN:-0}" != 1 ]; then copy_zip && { copied=1; kick; }; fi
      sleep "$POLL"; continue
    fi
    case "$st" in
      MOUNTING|DRIVER|TOOLCHAIN) ;;
      WAITING-ZIP)
        if [ "$copied" = 0 ] && { [ "$TOKEN_SENT" = 1 ] || [ "${NEED_HF_TOKEN:-0}" != 1 ]; }; then
          copy_zip || fp_die "the copy failed (see above); run this launcher again"; copied=1; kick
        fi ;;
      EXTRACTING) ;;                                 # accept reads the extracted packages; wait for them
      BASE|PACKAGE|BOOTING|WAITING-LICENCES)
        if [ "$accepted" = 0 ]; then
          rc=0; accept_licences || rc=$?
          case "$rc" in
            0) accepted=1 ;;
            3) say "  the package is still being extracted; asking again shortly" ;;
            *) say ""; say "Nothing was installed: the licences were not accepted (exit $rc)."
               say "The VM is still running and billing. Delete it: bash crusoe/delete-vm.sh $NAME"
               say "Or read the licences again later: bash launcher/launch.sh --name $NAME"; HINTED=1; exit 6 ;;
          esac
          if [ "$accepted" = 1 ]; then step "Installing (you can close this terminal; the install goes on)"; kick; kicked_after_accept=1; fi
        elif [ "$st" = WAITING-LICENCES ] && [ "$kicked_after_accept" -lt 3 ]; then
          kick; kicked_after_accept=$((kicked_after_accept + 1))
        fi ;;
      READY) print_finish "$IP"; HINTED=1; exit 0 ;;
      STOPPED)
        if [ "$REUSE" = 1 ] && [ "$restarted" = 0 ]; then
          say "  starting the setup again (a reconnect retries a stopped run once)"
          kick; restarted=1; stale="$line"; stale_polls=0; sleep "$POLL"; continue
        fi
        say ""; say "The VM's setup stopped: $msg"
        say "Its full log: ssh $SSH_USER@$IP sudo tail -80 $LOG_FILE"
        say "After a fix, run this launcher again with --name $NAME. The VM keeps billing until you stop or delete it."
        say "  delete:  bash $(here "$ROOT/crusoe/delete-vm.sh") $NAME"; HINTED=1
        exit 1 ;;
      *) ;;
    esac
    sleep "$POLL"
  done
}

[ "$FP_LAUNCH_LIB" = 1 ] && return 0 2>/dev/null
main "$@"
