# shellcheck shell=bash
# Character Kit creative packages: the crusoe CLI calls every script here shares. Sourced by create-vm.sh, stop-vm.sh,
# delete-vm.sh and launcher/launch.sh; it runs nothing by itself.
#
# Every command is from Crusoe's CLI reference (docs.crusoecloud.com/reference/cli, read 2026-10-18). JSON comes
# from `-f json` and is read with grep and sed, so a buyer needs neither jq nor python. The public IP sits at
# network_interfaces[].ips[].public_ipv4.address (support.crusoecloud.com, "How-To list details associated with a VM").
# These helpers never read, print or store a credential: the crusoe CLI keeps its own login in its own config.
#
# Whether a VM or a disk exists is read from the list commands, never inferred from an error: fp_vm_status and
# fp_disk_status print present, absent or error, and every caller treats error as a reason to stop.

FP_CRUSOE_DOCS="https://docs.crusoecloud.com/quickstart/installing-the-cli"

fp_die(){ echo "  !! $*" >&2; exit "${FP_DIE_CODE:-2}"; }

fp_need_crusoe(){ # the CLI is installed and logged in, or a clear stop
  command -v crusoe >/dev/null 2>&1 || fp_die "the crusoe CLI is not installed. Install it ($FP_CRUSOE_DOCS), log in, then run this again."
  crusoe whoami >/dev/null 2>&1 </dev/null || fp_die "the crusoe CLI is not set up (crusoe whoami failed). Run crusoe config init with your Crusoe API keys ($FP_CRUSOE_DOCS), then run this again."
}

fp_json_flat(){ tr -d '\n\r\t' | sed 's/": */":/g'; }   # one line, no space after a key's colon

fp_listed(){ # <list command words...> -- <name>: present | absent | error
  local args=() out
  while [ "$#" -gt 0 ] && [ "$1" != "--" ]; do args+=("$1"); shift; done
  shift
  if ! out="$(crusoe "${args[@]}" -f json </dev/null 2>/dev/null)"; then echo error; return 0; fi
  case "$(printf '%s' "$out" | fp_json_flat)" in
    *"\"name\":\"$1\""*) echo present ;;
    "["*|"{"*) echo absent ;;
    *) echo error ;;                                  # not JSON: never read as "absent"
  esac
}
fp_vm_status(){ fp_listed compute vms list -- "$1"; }
fp_disk_status(){ fp_listed storage disks list -- "$1"; }

fp_vm_json(){ crusoe compute vms get "$1" -f json </dev/null 2>/dev/null | fp_json_flat; }

fp_vm_ip(){ # the VM's public IPv4, or nothing yet
  fp_vm_json "$1" | grep -o '"public_ipv4":{[^}]*}' | grep -o '"address":"[0-9.]*"' | head -1 | cut -d'"' -f4
}

fp_vm_state(){ fp_vm_json "$1" | grep -o '"state":"[^"]*"' | head -1 | cut -d'"' -f4; }   # STATE_RUNNING, STATE_SHUTOFF, ...

fp_default_location(){ # the first location Crusoe lists for a single-GPU type (VM overview, docs.crusoecloud.com, 2026-10-18)
  case "$1" in
    l40s-48gb.1x) echo "us-east1-a" ;;          # also us-southcentral1-a
    a100-80gb.1x) echo "us-east1-a" ;;
    *) echo "" ;;
  esac
}

fp_valid_name(){ case "$1" in ""|*[!A-Za-z0-9_-]*) return 1 ;; *) return 0 ;; esac; }   # Crusoe: alphanumerics, _ and -
