#!/usr/bin/env python3
"""The licence gate of a creative package: every model licence, shown and accepted before anything downloads.

    python3 licence_gate.py <package dir> <package id> <state dir> install|--latest|--check|licences -- <MODELS row>...
    python3 licence_gate.py --self-test

ComfyUI Base runs this as its `base_licences` stage (lib/25-licences.sh), after the token check and before the
install changes anything. The base passes the package's MODELS rows from memory, so the gate checks exactly the
rows the base is about to download. It reads licences.json beside the package script (schema/licences.schema.json
in Colorado-Startups/character-kit) and shows every licence that covers a row and is not accepted yet.

  at a terminal       type accept, or anything else to stop
  with no terminal    ACCEPT_LICENCES="<id> <id> ..." in the environment, naming every licence the gate asks about
  --check             show the licences and say the install would ask; never asks, never records
  licences            the same as install: ask and record (the base's `licences` form, which installs nothing)

Acceptance is appended to <state dir>/licences.accepted, one tab-separated line per licence: the UTC time, the
package id, the licence id, a digest of the licence entry as shown, how it was accepted, and the licence URL. A
later run asks again for a licence that is new, or whose entry changed in any way (terms, URL, class, files).

Full text (decision 28). A licence whose class is in FULL_TEXT_CLASSES (use-restricted) is shown in full, after its
summary, when the package supplies the text: the entry's `text` field, else licences/<licence id>.txt or .md beside
licences.json. At a terminal a long text is paged: Enter shows the next screen, q prints the rest without stopping,
so every line is shown either way. Without a terminal it is printed whole; --check only says how long it is. The
text is part of the digest, so a changed text asks again. With no text supplied, the gate says the summary is not
the licence and points to its URL. A text file that exists but cannot be read stops the gate (exit 6).

Exit 0: every licence is accepted, or --check found the data sound. Exit 6: a licence is not accepted, or
licences.json is missing, unreadable, malformed, names another package, or leaves a MODELS row uncovered. The gate
fails closed on purpose: an install must never download under terms nobody was shown. Exit 2: usage.

Standard library only, Python 3.8 or newer, so it runs under the system python before any venv exists.
Source: Colorado-Startups/character-kit runtime/crusoe/licence_gate.py (migrated from the upstream creative package repository under Decision 37).
"""
import hashlib
import json
import math
import os
import re
import sys
import tempfile
import textwrap
import time
import unicodedata
from pathlib import Path

NOT_ACCEPTED = 6
USAGE = 2
MODES = ("install", "--latest", "--check", "licences")
# The class enum of schema/licences.schema.json, copied because the schema does not ship to the VM. tests/fp-base
# fails when the two differ, or when policy/licence_classes.json names a class this list lacks.
CLASSES = ("unrestricted", "use-restricted", "revenue-capped", "territory-limited", "noncommercial", "unstated")
ID_RE = re.compile(r"^[a-z0-9.+-]+$")
PKG_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
# Decision 28 and docs/legal/licence-notices.md section 3.3: the gate shows these classes' licences in full.
FULL_TEXT_CLASSES = ("use-restricted",)
TEXT_DIR = "licences"                     # <package dir>/licences/<licence id>.txt or .md
TEXT_EXTS = (".txt", ".md")
TEXT_MAX_BYTES = 1000000                  # a licence text larger than this is not a licence text; the gate stops
# Bidirectional-override and isolate characters can make a terminal show text in an order other than the file's.
BIDI = {chr(c) for c in list(range(0x202A, 0x202F)) + list(range(0x2066, 0x206A))}
INTRO = ("This install downloads {n} model file{s} ({size}) from their publishers. Each file comes under its own "
         "licence, and downloading or running a model means you accept its licence. Colorado Startups, Ltd. sells this "
         "installer, the workflow and the guide. The models are not ours, and we do not license them to you.")


class Unsound(Exception):
    """licences.json or the rows cannot be trusted; the gate stops before anything changes."""


# --------------------------------------------------------------------------- reading
def parse_rows(rows):
    """{file: bytes} for MODELS rows `category|Family|Purpose|file|url|bytes|note|alts`. A snapshot row ("dir/") is
    named without its slash, as licences.json names it."""
    out = {}
    for row in rows:
        parts = row.split("|")
        if len(parts) < 6 or not parts[3].strip("/"):
            raise Unsound("a MODELS row is malformed: %r" % row[:120])
        out[parts[3].rstrip("/")] = int(parts[5]) if parts[5].isdigit() else 0
    return out


def _need(entry, key, kind, where):
    if not isinstance(entry.get(key), kind):
        raise Unsound("%s: %r is missing or not a %s" % (where, key, kind.__name__ if isinstance(kind, type) else "value"))
    return entry[key]


def _str_list(entry, key, where, required=False):
    val = entry.get(key, None)
    if val is None and not required:
        return []
    if not isinstance(val, list) or not all(isinstance(v, str) and v for v in val) or (required and not val):
        raise Unsound("%s: %r must be a %slist of strings" % (where, key, "non-empty " if required else ""))
    return val


def load_licences(pkg_dir, pkg_id):
    """The licences.json entries, checked for every field the gate reads. tools/check_packages.py validates the
    whole schema at build time; this is the gate's own fail-closed check on the copy that reached the VM."""
    path = Path(pkg_dir) / "licences.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise Unsound("%s could not be read (%s)" % (path, exc))
    if not isinstance(data, dict) or data.get("schema") != "licences/1":
        raise Unsound("%s is not a licences/1 file" % path)
    if data.get("package") != pkg_id:
        raise Unsound("%s belongs to package %r, and this is %r" % (path, data.get("package"), pkg_id))
    lics = data.get("licences")
    if not isinstance(lics, list) or not lics:
        raise Unsound("%s lists no licences" % path)
    seen = set()
    for i, lic in enumerate(lics):
        where = "licences.json entry %d" % (i + 1)
        if not isinstance(lic, dict):
            raise Unsound(where + " is not an object")
        lid = _need(lic, "id", str, where)
        if not ID_RE.match(lid) or lid in seen:
            raise Unsound("%s: the id %r is malformed or repeated" % (where, lid))
        seen.add(lid)
        where = "licence %r" % lid
        _need(lic, "name", str, where)
        if lic.get("class") not in CLASSES:
            raise Unsound("%s: class %r is not one of %s" % (where, lic.get("class"), ", ".join(CLASSES)))
        if not str(_need(lic, "url", str, where)).startswith("https://"):
            raise Unsound("%s: the url must start with https://" % where)
        _need(lic, "source_read", str, where)
        _need(lic, "commercial_model_use", bool, where)
        _need(lic, "commercial_outputs", bool, where)
        _str_list(lic, "files", where, required=True)
        for key in ("opt_in_files", "terms", "notes", "territory_excluded"):
            _str_list(lic, key, where)
        for key in ("ai_label_required", "attribution_required"):
            if key in lic and not isinstance(lic[key], bool):
                raise Unsound("%s: %r must be true or false" % (where, key))
        if "revenue_cap_usd" in lic and (isinstance(lic["revenue_cap_usd"], bool)
                                         or not isinstance(lic["revenue_cap_usd"], (int, float))
                                         or not math.isfinite(lic["revenue_cap_usd"])
                                         or lic["revenue_cap_usd"] < 0):
            raise Unsound("%s: revenue_cap_usd must be a non-negative finite number" % where)
        if "text" in lic and (not isinstance(lic["text"], str) or not lic["text"].strip()):
            raise Unsound("%s: 'text' must be the licence's full text, a non-empty string" % where)
    return data, lics


def full_text(pkg_dir, lic):
    """(text, where it came from) for a licence the gate shows in full, or (None, None) when none is supplied:
    the entry's `text` field, else licences/<id>.txt or .md beside licences.json. A supplied file that cannot be
    read as UTF-8 text stops the gate, as a damaged licences.json does."""
    if lic["class"] not in FULL_TEXT_CLASSES:
        return None, None
    if "text" in lic:
        return clean_text(lic["text"]), "licences.json"
    for ext in TEXT_EXTS:
        rel = "%s/%s%s" % (TEXT_DIR, lic["id"], ext)
        path = Path(pkg_dir) / rel
        if not os.path.lexists(str(path)):
            continue
        if path.is_symlink() or not path.is_file():
            raise Unsound("%s is not a regular file" % rel)
        try:
            raw = path.read_bytes()
            if len(raw) > TEXT_MAX_BYTES:
                raise Unsound("%s is over %d bytes" % (rel, TEXT_MAX_BYTES))
            text = clean_text(raw.decode("utf-8"))
        except (OSError, UnicodeDecodeError) as exc:
            raise Unsound("%s could not be read (%s)" % (rel, exc))
        if not text.strip():
            raise Unsound("%s is empty" % rel)
        return text, rel
    return None, None


def clean_text(text):
    """The text as a terminal should show it: newlines normalised, tabs expanded, and control and bidirectional
    override characters dropped, so a licence file cannot move the cursor, recolour the screen or reorder words."""
    text = text.replace("\r\n", "\n").replace("\r", "\n").expandtabs(4)
    return "".join(ch for ch in text if ch == "\n" or (unicodedata.category(ch) != "Cc" and ch not in BIDI))


def covered_files(lic):
    return set(lic["files"]) | set(lic.get("opt_in_files", []))


def digest(lic, text=None, source=None):
    """The acceptance key: every field the buyer was shown, plus the full text when it came from a file (a `text`
    field is already in the entry). Any change asks again. With no file text the key is the entry alone, as it was
    before full texts existed, so an earlier acceptance still counts."""
    shown = dict(lic, _full_text_sha256=hashlib.sha256(text.encode("utf-8")).hexdigest()) \
        if text is not None and source != "licences.json" else lic
    return hashlib.sha256(json.dumps(shown, sort_keys=True, ensure_ascii=True).encode("ascii")).hexdigest()[:16]


def accepted(state_file, pkg_id):
    done = {}
    try:
        for line in state_file.read_text(encoding="utf-8").splitlines():
            f = line.split("\t")
            if len(f) >= 5 and f[1] == pkg_id:
                done[(f[2], f[3])] = f[0]
    except FileNotFoundError:
        pass
    return done


# --------------------------------------------------------------------------- showing
def size(n):
    return "%.0f MB" % (n / 1e6) if n < 1e8 else "%.1f GB" % (n / 1e9)


def wrap(text, indent, width=110):
    words, lines, cur = text.split(), [], ""
    for w in words:
        if cur and len(indent) + len(cur) + 1 + len(w) > width:
            lines.append(indent + cur)
            cur = w
        else:
            cur = (cur + " " + w).strip()
    if cur:
        lines.append(indent + cur)
    return "\n".join(lines)


def yes_no(flag):
    return "yes" if flag else "no"


def text_lines(text, width):
    """The full text wrapped to the screen, four spaces in; a line's own indent carries onto its wrapped part."""
    out = []
    for line in text.rstrip("\n").split("\n"):
        line = line.rstrip()
        if not line:
            out.append("")
            continue
        lead = " " * (len(line) - len(line.lstrip(" ")))
        out.extend(textwrap.wrap(line, width=max(40, width), initial_indent="    ", subsequent_indent="    " + lead,
                                 break_on_hyphens=False) or [""])
    return out


def page(lines, stdin, height):
    """Print every line. At a terminal, stop after each screen for Enter; q (or end of input) prints the rest at once."""
    per, i, rest = max(5, height - 2), 0, stdin is None
    while i < len(lines):
        chunk = lines[i:] if rest else lines[i:i + per]
        print("\n".join(chunk))
        i += len(chunk)
        if i < len(lines):
            sys.stdout.write("  -- line %d of %d. Press Enter for more, or type q and Enter for the rest at once -- "
                             % (i, len(lines)))
            sys.stdout.flush()
            answer = stdin.readline()
            print()
            rest = answer == "" or answer.strip().lower() == "q"


def show_full_text(lic, text, source, mode, stdin, screen, pad):
    if text is None:
        print(wrap("The lines above summarise this licence; they are not the licence. Its full text is not bundled "
                   "with this package. Read it in full at %s before you accept: the full text governs." % lic["url"], pad))
        return
    lines = text_lines(text, screen[0] - 2)
    if mode == "--check":
        print(wrap("Full text: %d lines, from %s. The install shows it in full before it asks." % (len(lines), source), pad))
        return
    print()
    print("  ---- The full text of the %s (%s). It governs; the lines above summarise it. ----" % (lic["name"], source))
    page(lines, stdin, screen[1])
    print("  ---- End of the %s ----" % lic["name"])


def screen_size(stdin, environ):
    """(columns, lines) of the buyer's terminal, read from stdin (stdout may be piped to the base's log). A terminal
    that reports no size (0, as a fresh pseudo-terminal does) falls back to COLUMNS and LINES, then 100 by 24."""
    def num(key, default):
        value = environ.get(key, "")
        return int(value) if value.isdigit() and int(value) > 0 else default
    try:
        size = os.get_terminal_size(stdin.fileno())
    except (AttributeError, OSError, ValueError):
        size = None
    cols = size.columns if size and size.columns > 0 else num("COLUMNS", 100)
    lines = size.lines if size and size.lines > 0 else num("LINES", 24)
    return cols, lines


def show(pkg_id, data, need, rows, texts=None, mode="install", stdin=None, screen=(100, 24)):
    """Every licence in `need`, summarised; a FULL_TEXT_CLASSES licence also in full (texts: {id: (text, source)}).
    `stdin` is the terminal to page at, or None to print the full texts whole."""
    texts = texts or {}
    print("\n== MODEL LICENCES: %s ==" % pkg_id)
    if data.get("notice"):
        print(wrap(data["notice"], "  "))
        print()
    print(wrap(INTRO.format(n=len(rows), s="" if len(rows) == 1 else "s", size=size(sum(rows.values()))), "  "))
    print()
    col = max(len(lic["id"]) for lic in need) + 3
    pad = "  " + " " * col
    for lic in need:
        mine = sorted(f for f in covered_files(lic) if f in rows)
        print("  %s%s: %d file%s, %s" % (lic["id"].ljust(col), lic["name"], len(mine), "" if len(mine) == 1 else "s",
                                          size(sum(rows[f] for f in mine))))
        print(pad + lic["url"])
        print(wrap("Commercial use of the model: %s. Commercial use of what you make: %s."
                   % (yes_no(lic["commercial_model_use"]), yes_no(lic["commercial_outputs"])), pad))
        duties = []
        if "revenue_cap_usd" in lic:
            duties.append("only while your yearly revenue is under US$%s" % format(int(lic["revenue_cap_usd"]), ","))
        if lic.get("territory_excluded"):
            duties.append("not licensed in " + ", ".join(lic["territory_excluded"]))
        if lic.get("ai_label_required"):
            duties.append("label published outputs as AI-generated")
        if lic.get("attribution_required"):
            duties.append("attribution required")
        if duties:
            print(wrap("Conditions: " + "; ".join(duties) + ".", pad))
        for t in lic.get("terms", []):
            print(wrap(t, pad))
        for n in lic.get("notes", []):
            print(wrap("Note: " + n, pad))
        opt = sorted(f for f in lic.get("opt_in_files", []) if f in rows)
        if opt:
            print(wrap("Switched off by default (opt-in): " + ", ".join(opt), pad))
        print(wrap("Read from the publisher's page: " + lic["source_read"], pad))
        if lic["class"] in FULL_TEXT_CLASSES:
            text, source = texts.get(lic["id"], (None, None))
            show_full_text(lic, text, source, mode, stdin, screen, pad)
    print()
    print(wrap("Every file, licence by licence: licences.json beside the package script, and the models and licences "
               "section of the package handbook.", "  "))


# --------------------------------------------------------------------------- the gate
def stop(msg):
    print("  !! STOPPED before anything changed: " + msg)
    return NOT_ACCEPTED


def gate(pkg_dir, pkg_id, state_dir, mode, row_args, environ=None, stdin=None):
    environ = os.environ if environ is None else environ
    stdin = sys.stdin if stdin is None else stdin
    try:
        rows = parse_rows(row_args)
        if not rows and not (Path(pkg_dir) / "licences.json").exists():
            return 0                                         # nothing downloads, and nothing claims to
        data, lics = load_licences(pkg_dir, pkg_id)
    except Unsound as exc:
        return stop("%s. Re-extract the package zip." % exc)
    uncovered = sorted(f for f in rows if not any(f in covered_files(lic) for lic in lics))
    if uncovered:
        return stop("licences.json names no licence for %s. Re-extract the package zip." % ", ".join(uncovered))
    live = [lic for lic in lics if covered_files(lic) & set(rows)]
    try:
        texts = {lic["id"]: full_text(pkg_dir, lic) for lic in live}
    except Unsound as exc:
        return stop("%s. Re-extract the package zip." % exc)
    keys = {lic["id"]: digest(lic, *texts[lic["id"]]) for lic in live}
    state_file = Path(state_dir) / "licences.accepted"
    done = accepted(state_file, pkg_id)
    need = [lic for lic in live if (lic["id"], keys[lic["id"]]) not in done]
    if not need:
        if live:
            when = max(done[(lic["id"], keys[lic["id"]])] for lic in live)
            print("  licences: every model licence of %s is accepted (last on %s, %s)" % (pkg_id, when, state_file))
        return 0

    need_ids = [lic["id"] for lic in need]
    given = set(re.split(r"[\s,]+", environ.get("ACCEPT_LICENCES", "").strip())) - {""}
    missing = [i for i in need_ids if i not in given]
    asks = mode != "--check" and bool(missing) and stdin.isatty()      # only then is there a person to page for
    show(pkg_id, data, need, rows, texts, mode, stdin if asks else None, screen_size(stdin, environ))
    if mode == "--check":
        print("  -> the install would ask you to accept: %s" % " ".join(need_ids))
        return 0
    if not missing:
        how = "ACCEPT_LICENCES"
        print("  accepted through ACCEPT_LICENCES: %s" % " ".join(need_ids))
    elif stdin.isatty():
        print()
        excluded = sorted({t for lic in need for t in lic.get("territory_excluded", [])})
        if excluded:
            print(wrap("Type accept only if you, and the machine this runs on, are outside %s." % ", ".join(excluded), "  "))
        print("  Type accept and press Enter to accept these licences. Anything else stops here.")
        print("  Nothing has been downloaded or changed yet.")
        sys.stdout.write("  > ")
        sys.stdout.flush()
        answer = stdin.readline().strip().lower()
        if answer != "accept":
            return stop("the licences were not accepted. Run the install again to read them and type accept.")
        how = "terminal"
    else:
        if given:
            print("  ACCEPT_LICENCES does not name: %s" % " ".join(missing))
        print("  !! STOPPED before anything changed: these licences are not accepted yet.")
        print(wrap("Read them above. To accept them without a terminal, set this in the environment and run the "
                   "install again:", "     "))
        print('       ACCEPT_LICENCES="%s"' % " ".join(need_ids))
        return NOT_ACCEPTED

    try:
        Path(state_dir).mkdir(parents=True, exist_ok=True)
        stamp = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        with state_file.open("a", encoding="utf-8") as fh:
            for lic in need:
                fh.write("%s\t%s\t%s\t%s\t%s\t%s\n" % (stamp, pkg_id, lic["id"], keys[lic["id"]], how, lic["url"]))
    except OSError as exc:
        return stop("the acceptance could not be recorded in %s (%s)." % (state_file, exc))
    print("  licences accepted and recorded in %s" % state_file)
    return 0


def main(argv):
    if argv[1:] == ["--self-test"]:
        return self_test()
    if len(argv) < 6 or argv[4] not in MODES or argv[5] != "--" or not PKG_RE.match(argv[2]):
        print(__doc__)
        return USAGE
    try:                                  # a licence text in a terminal that cannot show a character: "?", not a crash
        sys.stdout.reconfigure(errors="replace")
    except (AttributeError, ValueError):
        pass
    return gate(argv[1], argv[2], argv[3], argv[4], argv[6:])


# --------------------------------------------------------------------------- self-test
class _Tty:
    """A terminal that types one line per read: the same answer every time, or each answer of a list in turn (then
    end of input)."""

    def __init__(self, answer):
        self.answers = list(answer) if isinstance(answer, list) else None
        self.answer = answer
        self.reads = 0

    def isatty(self):
        return True

    def readline(self):
        self.reads += 1
        if self.answers is None:
            return self.answer + "\n"
        return self.answers.pop(0) + "\n" if self.answers else ""


class _Pipe:
    def isatty(self):
        return False

    def readline(self):
        return ""


def _entry(lid, files, **extra):
    e = {"id": lid, "name": lid.upper(), "class": "unrestricted", "url": "https://huggingface.co/demo/" + lid,
         "source_read": "https://huggingface.co/demo/%s 2026-10-18" % lid, "commercial_model_use": True,
         "commercial_outputs": True, "files": files}
    e.update(extra)
    return e


def self_test():
    """Seeds a known-clean and several known-bad packages in a scratch folder and checks each verdict."""
    rows = ["diffusion_models|Fam|Base|a.safetensors|https://huggingface.co/o/r/resolve/main/a.safetensors|100|a|",
            "text_encoders|Fam|Enc|b.safetensors|https://huggingface.co/o/r/resolve/main/b.safetensors|200|b|",
            "RMBG|||snap/|hf://o/snap|300|a snapshot|"]
    clean = {"schema": "licences/1", "package": "demo", "read": "2026-10-18",
             "licences": [_entry("apache-2.0", ["a.safetensors", "snap"]), _entry("mit", ["b.safetensors"])]}
    failures = []

    def check(name, got, want):
        if got != want:
            failures.append("%s: exit %s, want %s" % (name, got, want))

    import contextlib
    import io
    with tempfile.TemporaryDirectory() as td, contextlib.redirect_stdout(io.StringIO()):
        root = Path(td)

        def pkg(name, data):
            d = root / name
            d.mkdir()
            if data is not None:
                (d / "licences.json").write_text(json.dumps(data), encoding="utf-8")
            return d

        good = pkg("good", clean)
        st = root / "state"
        check("no tty, nothing accepted", gate(good, "demo", st, "install", rows, {}, _Pipe()), NOT_ACCEPTED)
        check("nothing recorded on a refusal", (st / "licences.accepted").exists(), False)
        check("--check never asks", gate(good, "demo", st, "--check", rows, {}, _Pipe()), 0)
        check("one id missing from ACCEPT_LICENCES",
              gate(good, "demo", st, "install", rows, {"ACCEPT_LICENCES": "apache-2.0"}, _Pipe()), NOT_ACCEPTED)
        check("a typed refusal", gate(good, "demo", st, "install", rows, {}, _Tty("no")), NOT_ACCEPTED)
        check("every id in ACCEPT_LICENCES",
              gate(good, "demo", st, "install", rows, {"ACCEPT_LICENCES": "apache-2.0, mit"}, _Pipe()), 0)
        recorded = (st / "licences.accepted").read_text(encoding="utf-8").splitlines()
        check("one line per licence", len(recorded), 2)
        check("accepted once, never asked again", gate(good, "demo", st, "install", rows, {}, _Pipe()), 0)
        changed = json.loads(json.dumps(clean))
        changed["licences"][1]["terms"] = ["A new term."]
        (good / "licences.json").write_text(json.dumps(changed), encoding="utf-8")
        check("a changed entry asks again", gate(good, "demo", st, "install", rows, {}, _Pipe()), NOT_ACCEPTED)
        check("typed accept", gate(good, "demo", st, "install", rows, {}, _Tty("ACCEPT")), 0)

        uncovered = json.loads(json.dumps(clean))
        uncovered["licences"][1]["files"] = ["other.safetensors"]
        check("a row with no entry", gate(pkg("uncovered", uncovered), "demo", root / "s2", "install", rows,
                                          {"ACCEPT_LICENCES": "apache-2.0 mit"}, _Pipe()), NOT_ACCEPTED)
        check("--check on a row with no entry", gate(root / "uncovered", "demo", root / "s2", "--check", rows,
                                                     {}, _Pipe()), NOT_ACCEPTED)
        check("licences.json missing", gate(pkg("bare", None), "demo", root / "s3", "install", rows,
                                            {"ACCEPT_LICENCES": "apache-2.0 mit"}, _Pipe()), NOT_ACCEPTED)
        check("no rows and no licences.json", gate(root / "bare", "demo", root / "s3", "install", [], {}, _Pipe()), 0)
        check("another package's file", gate(good, "other", root / "s4", "--check", rows, {}, _Pipe()), NOT_ACCEPTED)
        broken = pkg("broken", None)
        (broken / "licences.json").write_text("{not json", encoding="utf-8")
        check("unreadable JSON", gate(broken, "demo", root / "s5", "--check", rows, {}, _Pipe()), NOT_ACCEPTED)
        for i, bad in enumerate([{"class": "made-up"}, {"url": "http://huggingface.co/demo"}, {"commercial_outputs": "yes"},
                                 {"files": []}, {"revenue_cap_usd": "1M"}, {"id": "Bad Id"}]):
            data = json.loads(json.dumps(clean))
            data["licences"][0].update(bad)
            check("malformed entry %s" % bad, gate(pkg("bad%d" % i, data), "demo", root / "s6", "--check", rows, {},
                                                   _Pipe()), NOT_ACCEPTED)
        opt = json.loads(json.dumps(clean))
        opt["licences"][1] = _entry("mit", ["x.safetensors"], opt_in_files=["b.safetensors"])
        check("an opt-in file counts as covered", gate(pkg("opt", opt), "demo", root / "s7", "install", rows,
                                                       {"ACCEPT_LICENCES": "apache-2.0 mit"}, _Pipe()), 0)
        check("a malformed row", gate(good, "demo", root / "s8", "--check", ["only|three|fields"], {}, _Pipe()),
              NOT_ACCEPTED)
        full_text_cases(pkg, root, rows, check)
    for f in failures:
        print("FAIL " + f)
    print("licence_gate self-test: %d failure(s)" % len(failures))
    return 1 if failures else 0


def full_text_cases(pkg, root, rows, check):
    """Decision 28: a use-restricted licence shown in full (a bundled file or a `text` field), paged at a terminal,
    printed whole without one, counted under --check, part of the digest; a missing text named; a bad one refused."""
    import contextlib
    import io

    def run(pkg_dir, state, mode="install", environ=None, stdin=None):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            rc = gate(pkg_dir, "demo", root / state, mode, rows, {"LINES": "20", **(environ or {})}, stdin or _Pipe())
        return rc, out.getvalue()

    clauses = ["Clause %d. The licensee reads this line." % i for i in range(1, 61)]
    restricted = {"schema": "licences/1", "package": "demo", "read": "2026-10-18",
                  "licences": [_entry("apache-2.0", ["a.safetensors", "snap"]),
                               _entry("dino", ["b.safetensors"], **{"class": "use-restricted"})]}
    fdir = pkg("fulltext", restricted)
    (fdir / TEXT_DIR).mkdir()
    (fdir / TEXT_DIR / "dino.md").write_text("\n".join(clauses) + "\n\x1b[2J\u202eEnd.\n", encoding="utf-8")
    (fdir / TEXT_DIR / "apache-2.0.txt").write_text("APACHE FULL TEXT", encoding="utf-8")

    tty = _Tty(["", "", "", "accept"])
    rc, out = run(fdir, "f1", stdin=tty)
    check("full text, paged, then typed accept", rc, 0)
    check("every line of the full text shown", all(c in out for c in clauses), True)
    check("paged a screen at a time", ("line 18 of 61" in out, tty.reads), (True, 4))
    check("control and bidi characters dropped", ("\x1b" in out, "\u202e" in out, "End." in out), (False, False, True))
    check("an unrestricted licence's file is not shown in full", "APACHE FULL TEXT" in out, False)
    lic = restricted["licences"][1]
    record = root / "f1" / "licences.accepted"
    dino = [l for l in (record.read_text().splitlines() if record.exists() else []) if "\tdino\t" in l]
    check("the digest covers the full text", bool(dino) and dino[0].split("\t")[3] != digest(lic), True)
    check("accepted once, not asked again", run(fdir, "f1")[0], 0)
    with (fdir / TEXT_DIR / "dino.md").open("a", encoding="utf-8") as fh:
        fh.write("A new clause.\n")
    check("a changed full text asks again", run(fdir, "f1")[0], NOT_ACCEPTED)

    tty = _Tty(["q", "accept"])
    rc, out = run(fdir, "f2", stdin=tty)
    check("q prints the rest at once", (rc, tty.reads, all(c in out for c in clauses)), (0, 2, True))
    rc, out = run(fdir, "f3", environ={"ACCEPT_LICENCES": "apache-2.0 dino"})
    check("no terminal: printed whole, never paged", (rc, "Press Enter" in out, all(c in out for c in clauses)),
          (0, False, True))
    rc, out = run(fdir, "f4", mode="--check")
    check("--check counts the lines and shows none", (rc, "Full text: 62 lines" in out, clauses[30] in out),
          (0, True, False))

    inline = json.loads(json.dumps(restricted))
    inline["licences"][1]["text"] = "The whole licence, in licences.json."
    rc, out = run(pkg("inline", inline), "f5", stdin=_Tty("accept"))
    check("a text field is shown in full", (rc, "The whole licence, in licences.json." in out,
                                           "(licences.json)" in out), (0, True, True))
    inline["licences"][1]["text"] = "  "
    check("an empty text field is refused", run(pkg("blank", inline), "f6")[0], NOT_ACCEPTED)

    rc, out = run(pkg("notext", restricted), "f7", stdin=_Tty("accept"))
    check("no text: the summary is named as a summary, with the URL",
          (rc, "they are not the licence" in out, "https://huggingface.co/demo/dino" in out), (0, True, True))
    bad = pkg("badtext", restricted)
    (bad / TEXT_DIR).mkdir()
    (bad / TEXT_DIR / "dino.txt").write_bytes(b"\xff\xfe not UTF-8")
    check("an unreadable text file stops the gate", run(bad, "f8", environ={"ACCEPT_LICENCES": "apache-2.0 dino"})[0],
          NOT_ACCEPTED)


if __name__ == "__main__":
    sys.exit(main(sys.argv))
