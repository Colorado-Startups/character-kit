#!/bin/bash
# Character Kit creative packages on Crusoe Cloud: the VM's startup script. Colorado Startups, Ltd., coloradostartups.org.
#
# launcher/launch.sh gives this file to the VM as its Crusoe lifecycle startup script (CLI: --startup-script;
# console: "Startup script"). Crusoe runs it as root on EVERY boot, after the network is up. It is idempotent:
#
#   every boot    mount the persistent disk at /workspace; check the NVIDIA driver and the CUDA toolkit
#   first boot    wait for a package zip (launcher/launch.sh copies it; nothing is downloaded from us), extract it,
#                 install ComfyUI Base, then each package in the zip
#   licences      each package shows its model licences and installs nothing until they are accepted. The launcher
#                 asks you at your own terminal (startup.sh accept). Without the launcher, set ACCEPT_LICENCES below
#                 to the ids the log prints, then reboot.
#   then          start ComfyUI on port 8188 and JupyterLab on 8888, reachable only through an ssh tunnel
#
# Forms, run as root:
#   bash startup.sh             the boot run (what Crusoe runs; the launcher starts the same run with systemd-run)
#   bash startup.sh accept      at a terminal: each package's licences, shown and recorded; installs nothing
#   bash startup.sh status      print the status line
#
# Progress: tail -f /var/log/fp-startup.log. The status line: /var/lib/character-kit/status
#
# Reach ComfyUI from your own computer (Crusoe's default firewall opens ssh and nothing else, and ComfyUI has no login):
#   ssh -N -L 127.0.0.1:8188:127.0.0.1:8188 ubuntu@<the VM's public IP>      then open http://localhost:8188
# ComfyUI and JupyterLab listen on 127.0.0.1 only (ComfyUI Base, Colorado Startups edition), so the tunnel is the way in.
#
# Rules of this file: plain ASCII (Crusoe's limit), under 64 KB, never `set -e` (a startup script that dies leaves
# the VM up with nothing running and no explanation). Every step logs what it did and what to do if it stopped.
# ---------------------------------------------------------------------------------------------------------------

# ---- settings (edit here; a lifecycle script takes no arguments) -------------------------------------------------
ACCEPT_LICENCES="${ACCEPT_LICENCES:-}"          # the model licences you accept, by id, for the console path only.
                                                # Empty: the install stops at the licences and the log lists them.
WORKSPACE="/workspace"                          # ComfyUI Base's fixed home; the persistent disk mounts here
DROP="/var/tmp/fp-incoming"                     # where launcher/launch.sh puts the zip over scp (survives a reboot)
ZIP_WAIT_MINUTES="${ZIP_WAIT_MINUTES:-60}"      # how long a boot waits for a zip. The GPU bills while it waits, so
ZIP_WAIT_SHUTDOWN="${ZIP_WAIT_SHUTDOWN:-1}"     # 1: then shut the VM down (a stopped VM's GPU stops billing; disks bill on)
DRIVER_MIN="${DRIVER_MIN:-580}"                 # the base's own gate: CUDA 13 torch wheels need this driver
DRIVER_AUTOINSTALL="${DRIVER_AUTOINSTALL:-1}"   # 1: install driver DRIVER_MIN from NVIDIA's repository, then reboot once
DISK_DEV="${DISK_DEV:-}"                        # empty: find the one unmounted vd[b-z] disk
HF_TOKEN="${HF_TOKEN:-}"                        # optional: lifts the anonymous Hugging Face rate limit
LOG="/var/log/fp-startup.log"
STATE_DIR="/var/lib/character-kit"           # on the OS disk, so the status exists before /workspace is mounted
LOCK="/run/fp-startup.lock"
COMFY_URL="${COMFY_URL:-http://127.0.0.1:8188/}"
COMFY_READY_TIMEOUT="${COMFY_READY_TIMEOUT:-180}"
COMFY_READY_POLL="${COMFY_READY_POLL:-3}"
# FP_STARTUP_LIB=1: source this file for its functions and run nothing (tests/fp-base drives the functions one by
# one). Crusoe never sets it.
FP_STARTUP_LIB="${FP_STARTUP_LIB:-0}"

INBOX="$WORKSPACE/packages/incoming"
export DEBIAN_FRONTEND=noninteractive
log(){ printf '%s startup: %s\n' "$(date -u +%FT%TZ)" "$*" >&2; }  # stderr: safe inside $(...), and stderr is the log
status(){ # status <STATE> <message>: one line the launcher reads over ssh, and the log
  local state="$1" ts; shift
  ts="$(date -u +%FT%TZ)"
  mkdir -p "$STATE_DIR" 2>/dev/null && printf '%s %s %s\n' "$ts" "$state" "$*" > "$STATE_DIR/status.tmp" \
    && mv -f "$STATE_DIR/status.tmp" "$STATE_DIR/status"
  printf '%s startup: %s %s\n' "$ts" "$state" "$*" >&2
}
stopped(){ status STOPPED "$*"; return 1; }

# ---- 1. the persistent disk at /workspace --------------------------------------------------------------------------
mount_workspace(){
  if mountpoint -q "$WORKSPACE"; then log "$WORKSPACE is mounted ($(findmnt -no SOURCE "$WORKSPACE"))"; return 0; fi
  status MOUNTING "looking for the persistent disk"
  mkdir -p "$WORKSPACE"
  if grep -q " $WORKSPACE " /etc/fstab; then
    mount "$WORKSPACE" && { log "$WORKSPACE mounted from fstab"; return 0; }
    log "fstab has $WORKSPACE but the mount failed; looking for the disk again"
  fi
  local dev="$DISK_DEV" cands waited=0 d
  if [ -z "$dev" ]; then
    # Crusoe persistent disks are virtio: /dev/vd[b-z]; the OS disk holds / (vda). Take the one candidate, refuse two.
    while :; do
      cands="$(lsblk -dn -o NAME,TYPE,MOUNTPOINT | awk '$2=="disk" && $1 ~ /^vd[b-z]$/ && $3=="" {print "/dev/"$1}')"
      cands="$(for d in $cands; do lsblk -n -o MOUNTPOINT "$d" | grep -q . || echo "$d"; done)"
      [ -n "$cands" ] && break
      if [ "$waited" -ge 900 ]; then
        stopped "no persistent disk was attached within 15 minutes. Create one, attach it to this VM (crusoe compute vms attach-disks), then reboot."
        return 1
      fi
      if [ "$waited" = 0 ]; then status MOUNTING "waiting for a persistent disk to be attached (up to 15 minutes)"; fi
      sleep 15; waited=$((waited + 15))
    done
    set -- $cands
    if [ "$#" -gt 1 ]; then
      stopped "$# unmounted disks ($*). Set DISK_DEV=/dev/vdX at the top of the startup script and reboot."; return 1
    fi
    dev="$1"
  fi
  if blkid "$dev" >/dev/null 2>&1; then
    log "$dev already carries a filesystem ($(blkid -o value -s TYPE "$dev")); keeping it"
  elif disk_is_blank "$dev"; then
    log "formatting $dev as ext4 (its first MiB is zeros and wipefs finds no signature: a new, empty disk)"
    mkfs.ext4 -q -L fp-workspace "$dev" || { stopped "mkfs.ext4 $dev failed"; return 1; }
  else
    stopped "$dev holds data this script does not recognise (its first MiB is not all zeros, or wipefs found a signature). Nothing was formatted. Attach the right disk, or set DISK_DEV, then reboot."
    return 1
  fi
  local uuid; uuid="$(blkid -o value -s UUID "$dev")"
  [ -n "$uuid" ] || { stopped "no UUID on $dev"; return 1; }
  cp -n /etc/fstab /etc/fstab.fp-backup 2>/dev/null
  grep -q "UUID=$uuid " /etc/fstab || echo "UUID=$uuid $WORKSPACE ext4 defaults,nofail,x-systemd.device-timeout=30 0 2" >> /etc/fstab
  mount "$WORKSPACE" || { stopped "mount $WORKSPACE failed (see $LOG)"; return 1; }
  log "$WORKSPACE mounted from $dev (UUID $uuid), $(df -h --output=size "$WORKSPACE" | tail -1 | tr -d ' ')"
}

disk_is_blank(){ # <dev>: the first MiB reads as zeros AND wipefs finds no signature. A read error, a short disk or a
  # missing wipefs counts as not blank: this script formats only a disk it can prove is empty.
  local dev="$1" sig
  cmp -s -n 1048576 "$dev" /dev/zero || return 1
  command -v wipefs >/dev/null 2>&1 || return 1
  sig="$(wipefs -n "$dev" 2>/dev/null)" || return 1
  [ -z "$sig" ]
}

# ---- apt helpers: wait for the boot-time unattended-upgrades lock, add NVIDIA's CUDA repository once ------------------
apt_i(){ apt-get -o DPkg::Lock::Timeout=600 install -y -qq "$@"; }
# NVIDIA's cuda-keyring_1.1-1_all.deb, pinned by sha256 per Ubuntu release: each value is the file's own sha256 and
# matches the SHA256 line in that repository's Packages index (both read 2026-10-18).
keyring_sha256(){
  case "$1" in
    ubuntu2204) echo "d93190d50b98ad4699ff40f4f7af50f16a76dac3bb8da1eaaf366d47898ff8df" ;;
    ubuntu2404) echo "d2a6b11c096396d868758b86dab1823b25e14d70333f1dfa74da5ddaf6a06dba" ;;
    *) echo "" ;;
  esac
}
nvidia_repo(){
  [ -f /usr/share/keyrings/cuda-archive-keyring.gpg ] && return 0
  local dist want kr got rc=0
  # shellcheck source=/dev/null
  . "${OS_RELEASE:-/etc/os-release}"                    # OS_RELEASE: tests/fp-base only
  dist="ubuntu${VERSION_ID//./}"
  want="$(keyring_sha256 "$dist")"
  if [ -z "$want" ]; then log "no pinned cuda-keyring sha256 for $dist"; return 1; fi
  kr="$(mktemp /tmp/cuda-keyring.XXXXXX)" || return 1
  if curl -fsSL --proto '=https' --tlsv1.2 -o "$kr" "https://developer.download.nvidia.com/compute/cuda/repos/$dist/x86_64/cuda-keyring_1.1-1_all.deb"; then
    got="$(sha256sum "$kr" | cut -d' ' -f1)"
    if [ "$got" = "$want" ]; then
      dpkg -i "$kr" >/dev/null && apt-get -o DPkg::Lock::Timeout=600 update -qq || rc=1
    else
      log "cuda-keyring sha256 is $got, pinned $want: not installing it"; rc=1
    fi
  else
    rc=1
  fi
  rm -f "$kr"
  return "$rc"
}

# ---- 2. the NVIDIA driver gate (the base refuses a driver below DRIVER_MIN before downloading anything) ------------
driver_major(){ nvidia-smi --query-gpu=driver_version --format=csv,noheader 2>/dev/null | head -1 | cut -d. -f1; }
driver_gate(){
  local maj sentinel="$STATE_DIR/driver-installed"    # on the OS disk: a new VM on the same data disk gets its own driver
  maj="$(driver_major)"
  if [ -n "$maj" ] && [ "$maj" -ge "$DRIVER_MIN" ] 2>/dev/null; then
    log "NVIDIA driver $(nvidia-smi --query-gpu=driver_version,name,memory.total --format=csv,noheader | head -1) (>= $DRIVER_MIN)"; return 0
  fi
  log "NVIDIA driver is '${maj:-absent}', below $DRIVER_MIN"
  if [ "$DRIVER_AUTOINSTALL" != "1" ]; then
    stopped "driver ${maj:-absent} < $DRIVER_MIN and DRIVER_AUTOINSTALL=0. Install driver $DRIVER_MIN and reboot."; return 1
  fi
  if [ -f "$sentinel" ]; then
    stopped "driver $DRIVER_MIN was installed on $(cat "$sentinel") and the driver is still '${maj:-absent}'. Not rebooting again; check $LOG and 'apt list --installed | grep nvidia'."; return 1
  fi
  status DRIVER "installing NVIDIA driver $DRIVER_MIN from NVIDIA's CUDA repository; the VM reboots once after"
  nvidia_repo || { stopped "could not add NVIDIA's apt repository (see $LOG)"; return 1; }
  local pkg ok=0
  for pkg in "nvidia-driver-$DRIVER_MIN-open" "nvidia-open-$DRIVER_MIN" "nvidia-driver-$DRIVER_MIN" "cuda-drivers-$DRIVER_MIN"; do
    if apt-cache show "$pkg" >/dev/null 2>&1; then
      log "apt-get install $pkg"
      if apt_i "$pkg"; then ok=1; break; fi
    fi
  done
  [ "$ok" = 1 ] || { stopped "no installable driver $DRIVER_MIN package found (see $LOG)"; return 1; }
  mkdir -p "$STATE_DIR"; date -u +%FT%TZ > "$sentinel"
  status DRIVER "driver $DRIVER_MIN installed; rebooting once. The launcher reconnects by itself."
  sleep 3; reboot
  exit 0
}

# ---- 2b. the CUDA toolchain: packs that build kernels for this GPU need nvcc that links cuBLAS, and a C++ compiler.
#          Crusoe's curated image documents a driver and a docker runtime, not a toolkit. ------------------------------
toolchain_gate(){
  export PATH="/usr/local/cuda/bin:$PATH"
  if command -v nvcc >/dev/null 2>&1 && command -v g++ >/dev/null 2>&1; then
    log "CUDA toolchain: $(nvcc --version | grep -o 'release [0-9.]*'), $(g++ --version | head -1)"; return 0
  fi
  status TOOLCHAIN "installing build-essential and the CUDA 13 toolkit (nvcc, cuBLAS headers)"
  nvidia_repo || { stopped "could not add NVIDIA's apt repository (see $LOG)"; return 1; }
  apt_i build-essential || { stopped "apt could not install build-essential (see $LOG)"; return 1; }
  local pkg ok=0
  for pkg in cuda-toolkit-13-0 cuda-toolkit-13 cuda-toolkit; do
    if apt-cache show "$pkg" >/dev/null 2>&1; then log "apt-get install $pkg"; if apt_i "$pkg"; then ok=1; break; fi; fi
  done
  if [ "$ok" != 1 ] || ! command -v nvcc >/dev/null 2>&1; then
    stopped "no CUDA toolkit package installed (see $LOG)"; return 1
  fi
  log "CUDA toolchain installed: $(nvcc --version | grep -o 'release [0-9.]*')"
}

# ---- 3. the zips: adopt what the launcher dropped, wait for one, extract each -------------------------------------
adopt_drops(){ # move complete zips from DROP into the inbox; the launcher writes <name>.zip.part, then renames it
  local z
  mkdir -p "$INBOX"
  for z in "$DROP"/*-crusoe.zip; do
    [ -f "$z" ] || continue
    if python3 -m zipfile -t "$z" >/dev/null 2>&1; then
      mv -f "$z" "$INBOX/" && log "adopted $(basename "$z") from $DROP"
    else
      log "$z is not a readable zip yet; leaving it"
    fi
  done
}

wait_for_zip(){
  local waited=0
  adopt_drops
  while ! ls "$INBOX"/*-crusoe.zip >/dev/null 2>&1; do
    if [ "$waited" -ge $((ZIP_WAIT_MINUTES * 60)) ]; then
      if [ "$ZIP_WAIT_SHUTDOWN" = 1 ]; then
        stopped "no package zip arrived within $ZIP_WAIT_MINUTES minutes, so the VM shuts itself down to stop the GPU billing (its disks still bill). Start it again (crusoe compute vms start <name>) and run launcher/launch.sh --name <name>."
        sleep 3; shutdown -h now; return 1
      fi
      stopped "no package zip arrived within $ZIP_WAIT_MINUTES minutes. The VM is still running and billing. Run launcher/launch.sh from the unzipped package, or copy the zip to $INBOX/ and reboot."
      return 1
    fi
    if [ "$waited" = 0 ]; then status WAITING-ZIP "ready for a package zip (launcher/launch.sh copies it to $DROP). The GPU bills while this VM waits; after $ZIP_WAIT_MINUTES minutes without a zip it shuts down"; fi
    sleep 10; waited=$((waited + 10)); adopt_drops
  done
}

extract_zip(){ # extract_zip <zip> -> prints the folder; a zip whose sha256 matches the last extraction is not re-extracted
  local zip="$1" stem dst tmp sha
  stem="$(basename "$zip" .zip)"
  case "$stem" in ""|*[!a-z0-9-]*) stopped "$zip is not named <package>-crusoe.zip"; return 1 ;; esac
  dst="$WORKSPACE/packages/$stem"
  sha="$(sha256sum "$zip" | cut -d' ' -f1)"
  if [ -f "$dst/.fp-zip.sha256" ] && [ "$(cat "$dst/.fp-zip.sha256")" = "$sha" ]; then echo "$dst"; return 0; fi
  status EXTRACTING "$stem"
  python3 -m zipfile -t "$zip" >/dev/null 2>&1 || { stopped "$zip is damaged; copy it again"; return 1; }
  tmp="$WORKSPACE/packages/.extract-$stem"
  rm -rf "$tmp" && mkdir -p "$tmp" && (cd "$tmp" && python3 -m zipfile -e "$zip" .) || { stopped "could not extract $zip"; return 1; }
  if [ ! -f "$tmp/$stem/base/base.sh" ] || [ ! -d "$tmp/$stem/packages" ]; then
    rm -rf "$tmp"; stopped "$zip does not hold $stem/base and $stem/packages"; return 1
  fi
  rm -rf "$tmp/__MACOSX" "$dst"                    # an older zip of the same name: its installed packs and models stay put
  mv "$tmp/$stem" "$dst" && rmdir "$tmp" || { stopped "could not move $stem into place"; return 1; }
  echo "$sha" > "$dst/.fp-zip.sha256"
  log "extracted $stem (sha256 $sha)"
  echo "$dst"
}

# ---- 4. ComfyUI Base, then each package ------------------------------------------------------------------------------
export_settings(){ # inside an install's subshell: HF_TOKEN and ACCEPT_LICENCES reach the installer through its
  # environment, never as words on a command line (`env NAME=value` would put the token in env's argv, which
  # ps and /proc/<pid>/cmdline show). An empty setting stays out, as before.
  if [ -n "$HF_TOKEN" ]; then export HF_TOKEN; fi
  if [ -n "$ACCEPT_LICENCES" ]; then export ACCEPT_LICENCES; fi
}
install_base(){ # install_base <extracted folder>
  local dir="$1/base" home="$WORKSPACE/comfy-base" rc=0
  if [ -f "$home/base.sh" ] && [ -f "$home/state/boot.env" ] && cmp -s "$dir/MANIFEST.sha256" "$home/MANIFEST.sha256"; then
    log "ComfyUI Base $(tr -d '[:space:]' < "$home/VERSION") is installed at $home"; return 0
  fi
  status BASE "installing ComfyUI Base: uv, Python, torch, ComfyUI and the shared node packs"
  ( cd "$dir" || exit 1; export_settings; BASE_YES=1 PKG_NO_SUITE=1 bash ./comfyui-base-script.sh </dev/null ) || rc=$?
  if [ "$rc" != 0 ] || [ ! -f "$home/base.sh" ]; then
    stopped "the base install ended with rc=$rc. Read $LOG, then run: sudo bash $dir/comfyui-base-script.sh"; return 1
  fi
  log "ComfyUI Base installed"
}

install_package(){ # install_package <package folder>
  local dir="${1%/}" id rc=0
  id="$(basename "$dir")"
  if [ -f "$dir/.fp-installed" ]; then log "$id is installed ($(cat "$dir/.fp-installed"))"; return 0; fi
  [ -f "$dir/$id-script.sh" ] || { stopped "$dir holds no $id-script.sh"; return 1; }
  status PACKAGE "installing $id: its node packs and models, downloaded from their publishers"
  ( cd "$dir" || exit 1; export_settings
    COMFY_BASE="$WORKSPACE/comfy-base" BASE_YES=1 PKG_NO_SUITE=1 bash "./$id-script.sh" </dev/null ) || rc=$?
  if [ "$rc" = 6 ]; then   # the licence gate: nothing was downloaded or changed
    status WAITING-LICENCES "$id: its model licences are not accepted yet. launcher/launch.sh asks you; without it, read the licences in $LOG, put the ACCEPT_LICENCES line it prints at the top of this script, and reboot."
    return 1
  fi
  if [ "$rc" != 0 ]; then
    stopped "$id install ended with rc=$rc. Read $LOG, then run: sudo bash $dir/$id-script.sh (finished downloads are kept)"; return 1
  fi
  date -u +%FT%TZ > "$dir/.fp-installed"
  log "$id installed"
}

newest_base(){ # newest_base <folder>... -> the folder whose base/VERSION is highest
  local f
  for f in "$@"; do printf '%s %s\n' "$(tr -d '[:space:]' < "$f/base/VERSION")" "$f"; done | sort -V | tail -1 | cut -d' ' -f2-
}

# ---- 5. the boot: JupyterLab (token) and ComfyUI, from the base's own boot.sh ----------------------------------------
comfy_ready(){
  if command -v curl >/dev/null 2>&1; then
    curl -fsS --max-time 2 "$COMFY_URL" >/dev/null 2>&1
  else
    python3 -c 'import sys, urllib.request; urllib.request.urlopen(sys.argv[1], timeout=2).read(1)' "$COMFY_URL" >/dev/null 2>&1
  fi
}

boot(){
  local home="$WORKSPACE/comfy-base" tokf="$WORKSPACE/comfy-base/state/jupyter.token" waited=0
  [ -f "$home/boot.sh" ] || { stopped "$home/boot.sh is missing (the base install writes it)"; return 1; }
  mkdir -p "$home/state/logs"
  if [ ! -s "$tokf" ]; then ( umask 077; python3 -c 'import secrets;print(secrets.token_hex(24))' > "$tokf" ); fi
  # the token travels as a path to a root-owned 0600 file, never on a command line or in a unit's environment;
  # when the file is not safe, boot.sh gets no path and keeps JupyterLab off (it fails closed)
  local tokvar="JUPYTER_TOKEN_FILE=$tokf"
  if [ ! -s "$tokf" ] || [ "$(stat -c '%u %a' "$tokf" 2>/dev/null)" != "0 600" ]; then
    log "the JupyterLab token file $tokf is missing or not root-owned 0600; JupyterLab stays off"
    rm -f "$tokf"; tokvar="JUPYTER_TOKEN_FILE="
  fi
  if comfy_ready; then
    log "ComfyUI is already responding at $COMFY_URL"
  elif pgrep -f "comfy-base/boot.sh" >/dev/null 2>&1; then
    log "boot.sh is already running"
    status BOOTING "waiting for ComfyUI on 127.0.0.1:8188"
  else
    status BOOTING "starting ComfyUI and JupyterLab"
    # systemd-run detaches boot.sh from this script's cgroup, so it survives however Crusoe's runner ends the script.
    if command -v systemd-run >/dev/null 2>&1; then
      systemd-run --unit "fp-boot-$(date +%s)" --collect --property=KillMode=process \
        --setenv="$tokvar" --setenv=BOOT_HOME="$home" --setenv=PATH="$PATH" \
        bash -c "exec bash '$home/boot.sh' >> '$home/state/logs/boot.log' 2>&1" || log "systemd-run failed; falling back to nohup"
    fi
    sleep 2
    if ! pgrep -f "comfy-base/boot.sh" >/dev/null 2>&1; then
      env "$tokvar" BOOT_HOME="$home" nohup bash "$home/boot.sh" >> "$home/state/logs/boot.log" 2>&1 &
    fi
  fi
  while ! comfy_ready; do
    if [ "$waited" -ge "$COMFY_READY_TIMEOUT" ]; then
      stopped "ComfyUI did not respond at $COMFY_URL within ${COMFY_READY_TIMEOUT}s. Check $home/state/logs/boot.log"
      return 1
    fi
    sleep "$COMFY_READY_POLL"
    waited=$((waited + COMFY_READY_POLL))
  done
  status READY "ComfyUI is ready on 127.0.0.1:8188 and JupyterLab on 8888 (token in $tokf). From your computer: ssh -N -L 127.0.0.1:8188:127.0.0.1:8188 ubuntu@<public ip>, then open http://localhost:8188"
}

# ---- the forms ------------------------------------------------------------------------------------------------------
accept(){ # at a terminal: every extracted package's licences, through the package's own `licences` form
  local dir id top n=0 rc
  if [ ! -t 0 ]; then echo "startup.sh accept needs a terminal: ssh -t ubuntu@<ip> sudo bash $0 accept" >&2; return 2; fi
  if ! mountpoint -q "$WORKSPACE"; then echo "$WORKSPACE is not mounted yet; wait for the status to pass MOUNTING" >&2; return 3; fi
  for dir in "$WORKSPACE"/packages/*/packages/*/; do
    id="$(basename "$dir")"
    [ -f "$dir/$id-script.sh" ] || continue
    top="$(dirname "$(dirname "${dir%/}")")"
    n=$((n + 1)); rc=0
    # the zip's own base, never /workspace/comfy-base: that copy may be mid-install, and its manifest check would stop us
    ( cd "$dir" && COMFY_BASE="$top/base" bash "./$id-script.sh" licences ) || rc=$?
    if [ "$rc" != 0 ]; then
      echo; echo "  $id: the licences were not accepted (exit $rc). Nothing was downloaded or installed."; return 6
    fi
  done
  if [ "$n" = 0 ]; then echo "no package is extracted yet; wait for the status to pass EXTRACTING" >&2; return 3; fi
  echo; echo "  Every package's licences are accepted and recorded. The install can go on."
}

main(){
  local folders="" z f p
  if [ -t 1 ]; then exec > >(tee -a "$LOG") 2>&1; else exec >>"$LOG" 2>&1; fi
  log "=== run on $(hostname), $(uname -r), $(nproc) vCPU, $(free -g | awk '/^Mem/{print $2}') GB RAM ==="
  mkdir -p "$STATE_DIR"
  exec 9>>"$LOCK"
  if ! flock -n 9; then log "another run holds $LOCK; waiting for it to finish"; flock 9; fi
  mount_workspace || return 0
  driver_gate || return 0
  toolchain_gate || return 0
  wait_for_zip || return 0
  for z in "$INBOX"/*-crusoe.zip; do
    f="$(extract_zip "$z")" || return 0
    folders="$folders $f"
  done
  install_base "$(newest_base $folders)" || return 0
  for f in $folders; do
    for p in "$f"/packages/*/; do install_package "$p" || return 0; done
  done
  boot
}

[ "$FP_STARTUP_LIB" = 1 ] && return 0 2>/dev/null
case "${1:-}" in
  "")      main; exit 0 ;;
  accept)  accept; exit $? ;;
  status)  cat "$STATE_DIR/status" 2>/dev/null || echo "no status yet"; exit 0 ;;
  *)       echo "usage: bash startup.sh [accept | status]" >&2; exit 2 ;;
esac
