#!/usr/bin/env bash
# Create a Character Kit creative packages VM on Crusoe Cloud, from your own computer, with the crusoe CLI.
#
#   NAME=fp-brand-kit TYPE=l40s-48gb.1x bash crusoe/create-vm.sh
#
# launcher/launch.sh runs this for you, with the instance type from the package manifest. Settings (environment):
#   NAME        the VM name (required; letters, digits, _ and -)
#   TYPE        the Crusoe instance type (required), for example l40s-48gb.1x
#   LOCATION    default: the first location Crusoe lists for TYPE (crusoe-cli.sh); required for any other type
#   IMAGE       default ubuntu22.04-nvidia-pcie-docker:latest, Crusoe's curated Ubuntu 22.04 with the NVIDIA driver
#   DISK        default <NAME>-workspace          DISK_SIZE  default 400GiB
#   KEYFILE     your SSH public key, default ~/.ssh/id_ed25519.pub
#   STARTUP     default: startup.sh beside this file
#
# It creates the persistent disk (a disk of that name that already exists is kept, with its data), then the VM with
# startup.sh as its lifecycle startup script and the disk attached read-write, then starts it: Crusoe's create page
# says "Call crusoe compute vms start on the created VM before accessing it." The VM bills from the moment it runs.
set -Eeuo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=crusoe-cli.sh
. "$HERE/crusoe-cli.sh"

NAME="${NAME:-}"
TYPE="${TYPE:-}"
fp_valid_name "$NAME" || fp_die "set NAME to the VM name: letters, digits, _ and - only"
[ -n "$TYPE" ] || fp_die "set TYPE to a Crusoe instance type (crusoe compute vms types lists them)"
LOCATION="${LOCATION:-$(fp_default_location "$TYPE")}"
[ -n "$LOCATION" ] || fp_die "no default location for $TYPE: set LOCATION (crusoe locations list)"
IMAGE="${IMAGE:-ubuntu22.04-nvidia-pcie-docker:latest}"
DISK="${DISK:-$NAME-workspace}"
DISK_SIZE="${DISK_SIZE:-400GiB}"
KEYFILE="${KEYFILE:-$HOME/.ssh/id_ed25519.pub}"
STARTUP="${STARTUP:-$HERE/startup.sh}"
fp_valid_name "$DISK" || fp_die "DISK must be letters, digits, _ and - only"

fp_need_crusoe
[ -f "$KEYFILE" ] || fp_die "no SSH public key at $KEYFILE (ssh-keygen -t ed25519 makes one, or set KEYFILE)"
[ -f "$STARTUP" ] || fp_die "no startup script at $STARTUP"
[ "$(LC_ALL=C tr -d '\000-\177' < "$STARTUP" | wc -c | tr -d ' ')" = 0 ] || fp_die "$STARTUP carries non-ASCII characters; Crusoe rejects that"
[ "$(wc -c < "$STARTUP" | tr -d ' ')" -lt 65536 ] || fp_die "$STARTUP is 64 KB or more; Crusoe's limit is under 64 KB"
case "$(fp_vm_status "$NAME")" in
  absent) ;; present) fp_die "a VM named $NAME already exists. Pick another NAME, or reconnect: bash launcher/launch.sh --name $NAME" ;;
  *) FP_DIE_CODE=3 fp_die "the crusoe CLI could not list your VMs; nothing was created" ;;
esac
disk_state="$(fp_disk_status "$DISK")"
[ "$disk_state" != error ] || FP_DIE_CODE=3 fp_die "the crusoe CLI could not list your disks; nothing was created"

echo "1/3 persistent disk $DISK ($DISK_SIZE, $LOCATION)"
if [ "$disk_state" = present ]; then
  echo "    it exists; keeping it and its data"
else
  crusoe storage disks create --name "$DISK" --size "$DISK_SIZE" --location "$LOCATION" --block-size 4096 </dev/null
fi

echo "2/3 VM $NAME ($TYPE, $IMAGE, $LOCATION) with $(basename "$STARTUP") as its startup script"
crusoe compute vms create \
  --name "$NAME" \
  --type "$TYPE" \
  --location "$LOCATION" \
  --image "$IMAGE" \
  --keyfile "$KEYFILE" \
  --startup-script "$STARTUP" \
  --disk "name=$DISK,mode=read-write" </dev/null

echo "3/3 starting $NAME"
crusoe compute vms start "$NAME" </dev/null >/dev/null 2>&1 || echo "    start answered with an error; it is often already running ($(fp_vm_state "$NAME"))"

cat <<EOF

Created $NAME with disk $DISK. The GPU bills while it runs; the OS disk and the /workspace disk bill until you delete them.
  stop:    bash crusoe/stop-vm.sh $NAME
  delete:  bash crusoe/delete-vm.sh $NAME $DISK
EOF
