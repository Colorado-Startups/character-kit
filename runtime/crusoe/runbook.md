# Character Kit creative packages on Crusoe Cloud: runbook

*Written 2026-10-18 by lane fp-base. Everything about Crusoe below comes from Crusoe's own pages, read on
2026-10-18: crusoe.ai/cloud/pricing, the VM overview and managing-VMs pages and the CLI reference at
docs.crusoecloud.com. Nothing in this file has run on Crusoe yet. Section 6 is where each measured result goes.
This file is for operators; buyers get `START-HERE.md` and each package's handbook, and the zip does not carry it.*

## 1. The shape of it

One buyer, one VM, one persistent disk, one zip, one startup script.

| piece | value | source |
|---|---|---|
| VM type | the package manifest's `gpu.crusoe_type`; the launcher takes the largest `min_vram_gb` across a bundle's packages, and `--type` overrides it | `docs/package-spec.md` section 3.7 |
| single-GPU types | `l40s-48gb.1x` (1x L40S 48 GB PCIe) in `us-east1-a` and `us-southcentral1-a`; `a100-80gb.1x` (1x A100 80 GB PCIe) in `us-east1-a` | Crusoe VM overview |
| image | `ubuntu22.04-nvidia-pcie-docker:latest`, Crusoe's curated Ubuntu 22.04 with the NVIDIA driver for PCIe GPUs | Generators runbook, 2026-09-13; not re-read |
| disk | persistent, ext4, mounted at `/workspace`; the launcher sizes it as the package's model bytes plus 20%, plus 80 GiB, rounded up to 50 GiB, at least 150 GiB (a sizing rule, not a measurement) | `launcher/launch.sh` |
| startup script | `crusoe/startup.sh`, given at create time with `--startup-script`; Crusoe runs it as root on every boot | Crusoe CLI reference (`compute vms create`: "Must be a bash script smaller than 64 KB") |
| reaching ComfyUI | `ssh -N -L 127.0.0.1:8188:127.0.0.1:8188 ubuntu@<public ip>`, then `http://localhost:8188` | Crusoe's default VPC firewall rules allow SSH from the internet (accessing-VMs page); ComfyUI and JupyterLab bind 127.0.0.1 only and send no CORS header (decision 24, `UPSTREAM.md` B9 to B15), so the loopback tunnel is the only way in |
| node installs from the browser | blocked: ComfyUI-Manager `security_level = strong`, `allow_git_url_install` and `allow_pip_install` off | ComfyUI-Manager README at the pinned commit; `UPSTREAM.md` B16 |
| ssh user | `ubuntu` on the curated Ubuntu image | Generators runbook; Crusoe's page says "the default user for your operating system" |

## 2. Prices, read 2026-10-18 from crusoe.ai/cloud/pricing

| item | price |
|---|---|
| NVIDIA L40S 48 GB | US$1.50 per GPU-hour |
| NVIDIA A100 80 GB PCIe | US$2.00 per GPU-hour |
| NVIDIA A100 80 GB SXM | US$2.30 per GPU-hour |
| NVIDIA H100 80 GB | US$4.50 per GPU-hour |
| persistent disk | US$0.08 per GiB-month |
| network ingress and egress | not charged ("Crusoe Cloud does not charge for network ingress or egress") |

On-demand use is "billed per-hour (or per-second) with no minimum commitment" (the same page). The page shows one
price per GPU and does not label it on-demand or spot; the table reports the prices as listed.

What keeps billing after a stop (decision 23's wording): the base keeps models, workflows and outputs on the
persistent disk mounted at `/workspace`, and they survive a stop. Local ephemeral storage on a GPU VM is erased when
the VM stops (Crusoe Disks overview, docs.crusoecloud.com, read 2026-10-18), and `l40s-48gb.1x` lists none ("N/A" for local storage on Crusoe's instance page, read 2026-10-18). While
stopped, the GPU stops billing, but the OS disk (128 GB, VM overview) and the `/workspace` disk keep billing at
US$0.08 per GiB-month (crusoe.ai/cloud/pricing, read 2026-10-18). To stop all billing, delete the VM, its OS disk and
the `/workspace` disk. Arithmetic from those rates, not a measurement: a 150 GiB persistent disk costs US$12.00 a month, and
the OS disk US$10.24 a month, while they exist.

## 3. The buyer's path (launcher/launch.sh)

1. The buyer unzips the package and runs `bash launcher/launch.sh` in its folder.
2. The launcher checks the `crusoe` CLI (`crusoe whoami`), finds the buyer's SSH key, inspects the selected or
   auto-discovered package zip (validating archive integrity, paths, `base/base.sh`, and package metadata before
   planning), prints the plan (VM, type, location, disk rounded up to 50 GiB using exact arithmetic, hourly price from
   the manifest), and asks the Hugging Face API whether any model repo is gated.
   For each gated repo it checks, with a `HEAD` request, that the buyer's `HF_TOKEN` can read it, and stops with
   nothing created when it cannot (decision 28). It creates nothing until the buyer types `yes`.
3. `crusoe/create-vm.sh` creates the disk, then the VM with the startup script and the disk attached, then starts it.
4. The launcher waits for the public IP (`crusoe compute vms get <name> -f json`, `public_ipv4.address`) and for ssh.
5. The VM's first boot mounts the disk, installs the NVIDIA driver when the image's is older than 580 (one reboot),
   and installs the CUDA toolkit when `nvcc` is missing. NVIDIA's keyring package is checked against a pinned
   sha256 before `dpkg -i`. Then its status reads `WAITING-ZIP`. The GPU bills while it waits: after
   `ZIP_WAIT_MINUTES` (60) without a zip, the VM shuts itself down. The disk is formatted only when its first MiB is
   zeros and `wipefs -n` finds no signature; any other unrecognised disk stops the script with nothing formatted.
6. The launcher copies the zip and its own copy of `startup.sh` to `/var/tmp/fp-incoming/` (the zip as `.part`, then
   renamed) and starts a detached run (`systemd-run`). The VM extracts the zip and installs ComfyUI Base.
7. Once extraction is done, the launcher writes the buyer's `HF_TOKEN` (when a repo is gated) into the base's own
   `/workspace/comfy-base/state/tokens.env` (mode 600) over ssh stdin, then runs `sudo bash /var/tmp/fp-incoming/startup.sh accept` over `ssh -t`. The
   buyer reads each model licence and types `accept`, or stops there with nothing downloaded. The acceptance is
   recorded in `/workspace/comfy-base/state/licences.accepted`.
8. The launcher starts another detached run, which installs each package (the gate finds the acceptance recorded),
   then boots ComfyUI and probes `http://127.0.0.1:8188/` until it responds (or emits `STOPPED` pointing to
   `boot.log` on timeout). The launcher follows the status line until `READY`, then prints the loopback-bound tunnel
   command (`-L 127.0.0.1:8188:127.0.0.1:8188`) and the stop and delete commands. A closed laptop does not stop the
   install: `bash launcher/launch.sh --name <vm>` follows it again.

The status line is `/var/lib/character-kit/status`: `<UTC time> <STATE> <message>`, where STATE is one of
`MOUNTING DRIVER TOOLCHAIN WAITING-ZIP EXTRACTING BASE PACKAGE WAITING-LICENCES BOOTING READY STOPPED`. The full log
is `/var/log/fp-startup.log`. When polling, the launcher also checks `/var/log/fp-startup.log` and an optional
`LEGACY_STATUS_FILE`, picking the line with the newest UTC timestamp so a stale status file never masks a fresh run.

## 4. The console path (no launcher)

For an operator, or a buyer who prefers the console:

1. Infrastructure Cloud, Instances, Create: the type and location from section 1, the curated image, an SSH key,
   and `crusoe/startup.sh` pasted into the startup script field. Storage, Disks: a persistent disk in the same
   location, attached to the VM.
2. Copy the zip: `scp <id>-crusoe.zip ubuntu@<ip>:/var/tmp/fp-incoming/` (make the folder first with
   `ssh ubuntu@<ip> mkdir -p /var/tmp/fp-incoming`). The boot run adopts it within ten seconds.
3. Either `ssh -t ubuntu@<ip> sudo bash /workspace/packages/<id>-crusoe/crusoe/startup.sh accept` and then
   `sudo reboot`, or put `ACCEPT_LICENCES="<ids>"` at the top of the startup script (the log prints the exact line)
   and reboot.

## 5. Stopping and deleting

| goal | command | what it does |
|---|---|---|
| pause | `bash crusoe/stop-vm.sh <name>` | `crusoe compute vms stop <name> --yes`; the disks keep everything and keep billing |
| resume | `crusoe compute vms start <name>`, then `bash launcher/launch.sh --name <name>` | the public IP changes unless it is static (Crusoe's public IPs are dynamic by default); the boot run mounts the disk, finds everything installed, and boots |
| delete | `bash crusoe/delete-vm.sh <name>` | asks for the VM name typed at a terminal, deletes the VM, waits until Crusoe no longer lists it, then deletes the disk |

`delete-vm.sh` has no flag that skips the typed confirmation, on purpose. Crusoe's docs do not say whether deleting
a VM deletes an attached persistent disk, so the script checks and deletes the disk itself when it remains.

## 6. Measured on Crusoe

*Empty until the first run (decision 11: one Crusoe end-to-end run of brand-kit, after the maintainer's yes). Fill every row;
a row that did not run says so.*

| item | result | date |
|---|---|---|
| `crusoe compute vms create` leaves the VM running, or needs `vms start` | | |
| the field name and values of the VM state in `vms get -f json` | | |
| curated image driver version, and whether the 580 install ran | | |
| CUDA toolkit install time and `nvcc` version | | |
| disk detection: the persistent disk's device name | | |
| ComfyUI Base install wall time | | |
| the package's download rate and total install time | | |
| the licence prompt over `ssh -t` and the recorded acceptance | | |
| `READY` reached, and the tunnel opens ComfyUI | | |
| stop, start, and `launch.sh --name`: Running to `READY` | | |
| `delete-vm.sh`: whether the VM delete removed the disk, and the disk delete's own prompt | | |
| Crusoe's lifecycle runner: any time limit on the startup script | | |

## 7. Known gaps

- Nothing here has run on Crusoe. The steps most likely to need a fix on the first run: the VM state after create,
  the driver install, disk detection, and the JSON field names the launcher reads.
- `crusoe storage disks delete` lists no `--yes` flag, so `delete-vm.sh` leaves it attached to the buyer's terminal
  in case the CLI asks its own question.
- The launcher reads JSON with `grep` and `sed`, so buyers need neither `jq` nor `python3`. A change in Crusoe's
  JSON shape shows up as "no public IP after 10 minutes"; section 6 records the shape once measured.
