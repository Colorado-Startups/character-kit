#!/usr/bin/env bash
# Stop a Character Kit creative packages VM on Crusoe Cloud. Your disk keeps everything for next time.
#
#   bash crusoe/stop-vm.sh <vm name>
#
# Models, workflows and outputs live on the persistent disk at /workspace and survive a stop. Local ephemeral storage
# on a GPU VM is erased when the VM stops (Crusoe Disks overview, docs.crusoecloud.com, read 2026-10-18), and
# l40s-48gb.1x lists none ("N/A" for local storage on Crusoe's instance page, read 2026-10-18). While stopped, the GPU stops billing, but the OS disk and the /workspace disk keep billing
# at US$0.08 per GiB-month (crusoe.ai/cloud/pricing, read 2026-10-18). To stop all billing, delete the VM, its OS
# disk and the /workspace disk: bash crusoe/delete-vm.sh <vm name>.
set -Eeuo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=crusoe-cli.sh
. "$HERE/crusoe-cli.sh"

NAME="${1:-}"
fp_valid_name "$NAME" || fp_die "usage: bash crusoe/stop-vm.sh <vm name>"
fp_need_crusoe
case "$(fp_vm_status "$NAME")" in
  present) ;; absent) fp_die "no VM named $NAME in your Crusoe project (crusoe compute vms list)" ;;
  *) FP_DIE_CODE=3 fp_die "the crusoe CLI could not list your VMs; nothing was stopped" ;;
esac
crusoe compute vms stop "$NAME" --yes </dev/null
cat <<EOF

Stopped $NAME. The GPU stops billing; the OS disk and the /workspace disk keep billing until you delete them.
  start again:  crusoe compute vms start $NAME, then bash launcher/launch.sh --name $NAME
  delete:       bash crusoe/delete-vm.sh $NAME
EOF
