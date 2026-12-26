> **DRAFT for the maintainer and counsel.** Not legal advice. Not tax advice. Section 4 carries an open question for counsel.

# Licence notices: what reaches the buyer, and how

**Precedence.** Decisions 10, 12, 13, 21, 26 and 28 and `policy/licence_classes.json` win over this file.
Lane fp-base writes the shipped `THIRD_PARTY_NOTICES.md`; this file explains the duties behind it and
does not replace it. Each package's `licences.json` is the record for its models. If this file and any of
those disagree, they win, and lane fp-commerce fixes this file in the same change. Source ids such as
[GPL3] are listed in `sources.md`.

## 1. Four channels to the buyer

| Channel | What it carries | Owner |
|---|---|---|
| `THIRD_PARTY_NOTICES.md` in every zip | Software notices: the Comfy-Org template MIT notice in full, ComfyUI's GPL-3.0, each node pack and toolchain licence | lane fp-base, plus a section per package through the orchestrator |
| The licence gate on the VM | Each model's licence id, name, link and terms, shown before any download; the buyer types `accept` | lane fp-base (gate); package lanes (`licences.json`) |
| The handbook, section 5 | A models-and-licences table from `licences.json`, with opt-in models listed apart | package lanes |
| The store and the terms | The catalog's `licences` array per package; terms sections 3, 5.4 and 7 | lane L18 (site); lane fp-commerce (terms) |

The zip carries no model files (CLAUDE.md hard rule 1). So the model channel is the gate, not a file in
the zip.

## 2. Who carries which duty

- **The buyer is the model licensee.** The installer downloads each model from its publisher onto the
  buyer's VM, after the buyer accepts the licence (decision 13; terms section 3).
- **We redistribute no weights.** Redistribution duties in a model licence, such as Apache-2.0 section 4
  (give a copy of the licence, carry the NOTICE file), fall on whoever redistributes. That is the
  publisher, or the buyer if they share files later. Our duty is to describe each licence accurately, link
  it, and gate the download on acceptance.
- **We do convey the zip.** Anything inside it that is someone else's open-source work brings its
  notice duty with it (sections 4 and 5).

## 3. Model licences by class

The class and the default, opt-in or refuse decision come from `policy/licence_classes.json` through
`decide()` (decision 10).

| Class | Decision | Duties that reach the buyer | How they reach the buyer |
|---|---|---|---|
| unrestricted (Apache-2.0, MIT, BSD, CC0, CC-BY) | default | Keep notices if they redistribute; CC-BY needs attribution of the model | gate and handbook link the licence text |
| use-restricted (OpenRAIL family) | opt-in | A list of prohibited uses, which they must pass on if they redistribute | gate shows the use restrictions; handbook names the model as opt-in |
| revenue-capped | opt-in | Commercial use only below the stated revenue cap; any extra duties in the licence | gate shows the cap; catalog shows `revenue_cap_usd` |
| territory-limited, noncommercial, unstated | refuse | none, the model never ships | not applicable |

### 3.1 Cross-check of the planned default models

Hugging Face API `cardData.license` on 2026-10-18 [HF-API]. Package lanes own each `licences.json` and
re-verify from the licence file itself; this table is a cross-check, not the record.

| Package (PLAN.md) | Model repo | API licence tag |
|---|---|---|
| brand-kit, social-studio, illustration-kit | Qwen/Qwen-Image | apache-2.0 |
| brand-kit, social-studio, illustration-kit | Qwen/Qwen-Image-2512 | apache-2.0 |
| product-shots | Qwen/Qwen-Image-Edit-2511 | apache-2.0 |
| product-shots (decision 21) | ZhengPeng7/BiRefNet, shipped as the Comfy-Org/BiRefNet repackage | mit (both repos) |
| promo-video | Wan-AI/Wan2.2-TI2V-5B | apache-2.0 |
| promo-video | Wan-AI/Wan2.2-I2V-A14B | apache-2.0 |
| promo-video, opt-in only | Lightricks/LTX-2 | other: `ltx-2-community-license-agreement` |
| voice-music | hexgrad/Kokoro-82M | apache-2.0 |
| voice-music | Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice | apache-2.0 |
| voice-music | ACE-Step/Ace-Step1.5 | mit |
| 3d-mockups | microsoft/TRELLIS.2-4B | mit |
| 3d-mockups (decision 28) | Meta's DINOv3 encoder, which TRELLIS.2 needs on every stage | Meta's DINOv3 License; use-restricted, approved by the maintainer as a default on 2026-10-18 for the version "Last Updated: August 19, 2025" only (decision 28) |

Two notes from the same read:

- LTX-2's API record showed `gated: false` on 2026-10-18 [LTX2]. PLAN.md describes it as gated. Lane
  fp-promo-video should state what it found when it re-reads the repo.
- The Qwen3-TTS repo name above ends in "CustomVoice". Decision 30 allows consent-based voice cloning. Lane
  fp-voice-music should confirm any cloning path requires the recorded consent statement in
  `voice-consent-script.md`.

### 3.2 Third-party conversions (decision 26)

A model file can come from a pinned third-party conversion of a publisher's weights. The first case is
`kokoro_v1.onnx` from taylorchu/kokoro-onnx, converted from hexgrad/Kokoro-82M (decision 26).

- **Two licences reach the buyer.** The publisher's licence covers the weights: Apache-2.0 for
  Kokoro-82M [HF-API]. The converter's licence covers the conversion: MIT for taylorchu/kokoro-onnx
  [KOKORO-ONNX].
- **The stricter one governs.** `licences.json` lists both entries for the file. `decide()` runs on each,
  and the stricter decision applies to the file (decision 26).
- **The gate shows both.** The buyer accepts both licences before the file downloads. The handbook table
  lists both on the same row.
- **Why both matter.** A conversion does not remove the publisher's terms from the weights inside it. A
  permissive converter licence never loosens a stricter publisher licence.

### 3.3 DINOv3 in 3D Mockups (decision 28)

Decision 28 lets the maintainer approve one named use-restricted licence, by version, for a default path. The maintainer approved
DINOv3 on 2026-10-18, for the version "Last Updated: August 19, 2025" only (decision 28). A new version of the
licence needs a new approval; until then the new version stays opt-in under decision 10.

- **The buyer accepts Meta's terms at the gate.** The licence gate shows the full DINOv3 License text, which
  governs. Decision 28 summarises it from the licence's August 19, 2025 version, as read by lane
  fp-3d-mockups and a reviewer on 2026-10-18.
- **What the buyer agrees to**, per decision 28's summary:
  - no reverse engineering of the DINO materials;
  - no activities subject to ITAR or barred by trade controls, including military, nuclear, espionage and
    weapons uses, and the buyer must not be a target of trade controls;
  - an acknowledgement of DINOv3 in publications;
  - compliance with privacy and data-protection law;
  - the licence passes on with any redistribution;
  - the licence ends if the buyer sues Meta claiming the materials or outputs infringe; the buyer
    indemnifies Meta against third-party claims from their use; on any ending, the buyer deletes the
    materials;
  - Meta may change the terms, effective at once.
- **How it reaches the buyer.** The gate shows the full text and records acceptance (lane fp-base). The
  handbook lists DINOv3 with these points and a link (lane fp-3d-mockups). Terms section 3.4 covers extra
  duties in every model licence.
- **Download.** The file comes from Meta's own gated Hugging Face repository with the buyer's own token
  (decision 28). We never mirror it.

### 3.4 AI-content labelling duties

Only one planned model licence imposes a labelling duty: LTX-2, opt-in in Promo Video.

- **The duty.** LTX-2's use restrictions bar placing generated content in any context without expressly
  stating that it is machine generated [LTX2, Attachment A, item 5].
- **Related bars in the same list.** Impersonating others without consent, deepfakes included
  [LTX2, Attachment A, item 7]. Entities with annual revenue of at least $10,000,000 need a paid
  commercial licence [LTX2, section 2].
- **Who carries it.** The buyer who enables LTX-2 and publishes its output.
- **How it reaches the buyer:**
  1. `licences.json` marks the entry `ai_label_required: true` and `revenue_cap_usd: 10000000` (lane
     fp-promo-video).
  2. The gate shows both before download (lane fp-base).
  3. The handbook gives a "Labelling" step for LTX-2 output, with an example caption such as "Made with
     AI" (lane fp-promo-video).
  4. The catalog carries `ai_label_required` to the store, which shows it on the package page (lane L18).
  5. Terms section 7 bars presenting machine-generated content as human-made where a licence requires a
     label.
- **Apache-2.0 and MIT models** carry no labelling duty in their licences [HF-API tags; licence texts].
  Laws on labelling AI content were not researched by this lane. That is a question for counsel before the
  store goes public.

## 4. ComfyUI and node packs (GPL-3.0)

### 4.1 Facts, from lane fp-base's branch

Read from lane fp-base's unmerged branch on 2026-10-18 [FP-BASE-BRANCH]:

- The installer clones ComfyUI from GitHub onto the buyer's VM and checks out a release tag. ComfyUI is
  GPL-3.0 [COMFY-GPL].
- The shared node packs are also cloned on the VM, pinned by commit. Their licences are MIT, GPL-3.0 and
  Apache-2.0, per GitHub's licence API as recorded there.
- The zip itself carries the base installer (shell and Python), the launcher, the Crusoe scripts, the
  workflow JSON, the guide and the notices.

### 4.2 What GPL-3.0 asks, and when

- GPL-3.0 duties attach when someone "conveys" a covered work, meaning propagation that lets others make
  or receive copies [GPL3, section 0].
- Conveying source copies requires a copyright notice, intact licence notices and a copy of the licence
  [GPL3, section 4].
- Conveying a modified version also requires a notice that it was modified, with a date, and licensing the
  whole work under GPL-3.0 [GPL3, section 5(a) to 5(c)].
- No one may impose further restrictions on the rights GPL-3.0 grants [GPL3, section 10].
- An "aggregate" of separate and independent works on one medium does not spread GPL-3.0 to the other
  parts [GPL3, section 5, last paragraph].

### 4.3 How that maps to the zip

| Part | Conveyed by us? | Duty |
|---|---|---|
| ComfyUI | No. The buyer's VM clones it from GitHub. | A notice that it is GPL-3.0, with its source URL. `THIRD_PARTY_NOTICES.md` carries this as a courtesy and for accuracy. |
| Node packs | No. Cloned on the VM by pinned commit. | Same as ComfyUI. Decision 12 requires GPL-3.0-compatible packs, because they run inside ComfyUI. |
| Any GPL code copied into the zip (a vendored node, a patched file) | Yes. | The full GPL-3.0 text, kept notices, modification notices with dates, the source (already in the zip), and no extra restrictions. Terms section 5.4 carves such parts out of the licence limits. |
| Our installer, launcher and scripts | Yes. | Open question, section 4.4. |
| Workflow JSON | Yes. | MIT notice where it derives from a Comfy-Org template (section 5). |

### 4.4 Open question for counsel

Are the base installer and its Python helpers a "work based on" ComfyUI, or a separate work aggregated
with it? Facts on each side:

- **Separate:** the shell scripts start ComfyUI as its own process and talk to it over the command line
  and HTTP. They do not ship ComfyUI.
- **Separate:** workflow JSON is data that ComfyUI reads.
- **Closer to derived:** any Python file that imports ComfyUI modules and runs inside ComfyUI's process,
  as a custom node does. Lane fp-base should list any such file in the base (`base/py/` on its branch).

The answer decides whether terms section 5.3's no-redistribution limit can apply to the base. Until
counsel answers, section 5.4's carve-out protects buyers' GPL rights either way.

## 5. Comfy-Org workflow templates (MIT)

- Package workflows start from Comfy-Org templates where one exists, and record the template in
  `extra.source_template` (decision 12; `docs/package-spec.md` section 3.2).
- A shipped workflow built from a template contains a substantial portion of it. MIT requires its
  copyright and permission notice in all copies or substantial portions [TMPL-MIT].
- `THIRD_PARTY_NOTICES.md` carries the full MIT notice, "Copyright (c) 2023-present Comfy Org" [TMPL-MIT].
  Lane fp-base's branch already does.
- Each handbook's "Credits" section names the template id (`docs/package-spec.md` section 5).

## 6. Checklist

| # | Check | Owner |
|---|---|---|
| 1 | `THIRD_PARTY_NOTICES.md` carries the full Comfy-Org MIT notice | fp-base |
| 2 | It names ComfyUI as GPL-3.0 with its source URL, and every pack with licence and commit | fp-base, package lanes |
| 3 | If any GPL code ships inside a zip, the full GPL-3.0 text ships too, with modification notices | fp-base |
| 4 | fp-base lists any base file that imports ComfyUI modules, for the counsel question in 4.4 | fp-base |
| 5 | Every model file has a `licences.json` entry from the publisher's own page, read on a stated date | package lanes |
| 6 | A converted file lists both licences, and the stricter decision governs (decision 26) | fp-voice-music |
| 7 | LTX-2's entry sets `ai_label_required` and `revenue_cap_usd`; its handbook has a labelling step | fp-promo-video |
| 8 | Voice cloning is opt-in and off by default, and runs only with the voice owner's recorded consent statement (`voice-consent-script.md`; decision 30) | fp-voice-music |
| 9 | The store shows each package's licences and the AI-label flag | L18 |
| 10 | Counsel answers section 4.4 and the labelling-law question in 3.4 | the maintainer |
| 11 | The DINOv3 entry carries the licence version the maintainer approved, and the handbook lists its duties (section 3.3) | fp-3d-mockups |
