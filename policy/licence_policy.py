#!/usr/bin/env python3
"""Which model licences may ship on a package's default path.

Precedence: `policy/licence_classes.json` holds the classes and their fallback decisions as data. This
module is the one place that turns a licences.json entry into a decision. tools/check_packages.py imports
`decide()`; nothing else re-implements it.

Decisions:
  "default"  the model may load on the shipped default path
  "opt-in"   the model may ship only switched off, named in the handbook as opt-in
  "refuse"   the model may not ship in any form

Standard library only, Python 3.9 or newer. Run `python3 policy/licence_policy.py --self-test`.
Exit codes: 0 pass, 1 a self-test case failed, 3 could not read the classes file.
"""
from __future__ import annotations

import json
import math
import sys
from pathlib import Path

CLASSES_FILE = Path(__file__).with_name("licence_classes.json")
DECISIONS = ("default", "opt-in", "refuse")


def load_classes(path: Path = CLASSES_FILE) -> dict:
    with path.open(encoding="utf-8") as fh:
        return json.load(fh)["classes"]


def _is_nonneg_number(value: object) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and value >= 0


def decide(entry: dict, classes: dict | None = None) -> str:
    """Return "default", "opt-in" or "refuse" for one licences.json entry.

    `entry` carries at least `class`; a revenue-capped entry carries `revenue_cap_usd`, and a
    territory-limited one carries `territory_excluded`. An unknown class is refused.
    """
    classes = classes if classes is not None else load_classes()
    cls = entry.get("class")
    if cls not in classes:
        return "refuse"
    # The booleans must agree with the class. An entry that says the model or its outputs may not be used
    # commercially is refused, whatever class it claims.
    if entry.get("commercial_model_use") is False or entry.get("commercial_outputs") is False:
        return "refuse"
    if cls == "revenue-capped" and not _is_nonneg_number(entry.get("revenue_cap_usd")):
        return "refuse"  # a cap we cannot state is a cap we cannot tell the buyer about
    if cls == "territory-limited" and not entry.get("territory_excluded"):
        return "refuse"
    # A cap or a territory list belongs only to its own class; anywhere else it means the class is wrong.
    if cls != "revenue-capped" and entry.get("revenue_cap_usd") is not None:
        return "refuse"
    if cls != "territory-limited" and entry.get("territory_excluded"):
        return "refuse"
    # the maintainer may approve a named use-restricted licence as a default (decision 28).
    if cls == "use-restricted":
        approved = classes[cls].get("approved_defaults", {})
        entry_id = entry.get("id")
        record = approved.get(entry_id) if isinstance(approved, dict) and isinstance(entry_id, str) else None
        if isinstance(record, dict) and record.get("version") and record.get("version") == entry.get("version"):
            return "default"
    # The maintainer may approve named Pragmatic Open-Source revenue-capped licences as defaults (decision 36).
    elif cls == "revenue-capped":
        floor = classes[cls].get("pragmatic_oss_floor_usd")
        approved = classes[cls].get("approved_defaults", {})
        entry_id = entry.get("id")
        record = approved.get(entry_id) if isinstance(approved, dict) and isinstance(entry_id, str) else None
        if (
            isinstance(record, dict)
            and _is_nonneg_number(floor)
            and floor > 0
            and _is_nonneg_number(record.get("revenue_cap_usd"))
            and record["revenue_cap_usd"] >= floor
            and record.get("version")
            and record.get("version") == entry.get("version")
            and entry["revenue_cap_usd"] == record["revenue_cap_usd"]
            and (not record.get("ai_label_required") or entry.get("ai_label_required") is True)
            and (not record.get("attribution_required") or entry.get("attribution_required") is True)
        ):
            return "default"
    return classes[cls]["fallback"]


def _self_test() -> int:
    try:
        classes = load_classes()
    except (OSError, ValueError, KeyError) as exc:
        print(f"could not check: {exc}", file=sys.stderr)
        return 3
    cases = [
        ({"class": "unrestricted"}, "default"),
        ({"class": "unrestricted", "commercial_model_use": True, "commercial_outputs": True}, "default"),
        ({"class": "unrestricted", "commercial_model_use": False, "commercial_outputs": True}, "refuse"),
        ({"class": "revenue-capped", "revenue_cap_usd": 10_000_000, "commercial_outputs": False}, "refuse"),
        ({"class": "use-restricted"}, "opt-in"),
        ({"class": "use-restricted", "id": "approved-x", "version": "v1"}, "default"),
        ({"class": "use-restricted", "id": "approved-x", "version": "v2"}, "opt-in"),
        ({"class": "use-restricted", "id": "approved-x"}, "opt-in"),
        ({"class": "unrestricted", "revenue_cap_usd": 1_000_000}, "refuse"),
        ({"class": "unrestricted", "territory_excluded": ["EU"]}, "refuse"),
        ({"class": "use-restricted", "id": "approved-x", "version": "v1", "territory_excluded": ["EU"]}, "refuse"),
        ({"class": "revenue-capped", "revenue_cap_usd": 10_000_000}, "opt-in"),
        ({"class": "revenue-capped", "id": "approved-cap", "version": "1.0", "revenue_cap_usd": 5_000_000}, "default"),
        ({"class": "revenue-capped", "id": "approved-cap", "version": "2.0", "revenue_cap_usd": 5_000_000}, "opt-in"),
        ({"class": "revenue-capped", "id": "approved-cap", "version": "1.0", "revenue_cap_usd": 1_000_000}, "opt-in"),
        (
            {
                "class": "revenue-capped",
                "id": "approved-label",
                "version": "2.x",
                "revenue_cap_usd": 10_000_000,
                "ai_label_required": True,
            },
            "default",
        ),
        ({"class": "revenue-capped", "id": "approved-label", "version": "2.x", "revenue_cap_usd": 10_000_000}, "opt-in"),
        (
            {
                "class": "revenue-capped",
                "id": "approved-attr",
                "version": "1.0",
                "revenue_cap_usd": 1_000_000,
                "attribution_required": True,
            },
            "default",
        ),
        ({"class": "revenue-capped", "id": "approved-attr", "version": "1.0", "revenue_cap_usd": 1_000_000}, "opt-in"),
        ({"class": "revenue-capped", "id": "unapproved-cap", "version": "1.0", "revenue_cap_usd": 1_000_000}, "opt-in"),
        ({"class": "revenue-capped", "revenue_cap_usd": True}, "refuse"),
        ({"class": "revenue-capped", "revenue_cap_usd": -1}, "refuse"),
        ({"class": "revenue-capped", "revenue_cap_usd": float("inf")}, "refuse"),
        ({"class": "revenue-capped", "revenue_cap_usd": float("nan")}, "refuse"),
        ({"class": "revenue-capped", "id": "approved-cap", "version": "1.0", "revenue_cap_usd": 5_000_000, "commercial_model_use": False}, "refuse"),
        ({"class": "revenue-capped", "id": "approved-cap", "version": "1.0", "revenue_cap_usd": 5_000_000, "territory_excluded": ["US"]}, "refuse"),
        ({"class": "revenue-capped"}, "refuse"),
        ({"class": "territory-limited", "territory_excluded": ["EU", "UK", "KR"]}, "refuse"),
        ({"class": "territory-limited"}, "refuse"),
        ({"class": "noncommercial"}, "refuse"),
        ({"class": "unstated"}, "refuse"),
        ({"class": "made-up"}, "refuse"),
        ({}, "refuse"),
    ]
    test_classes = json.loads(json.dumps(classes))
    test_classes["use-restricted"]["approved_defaults"] = {
        "approved-x": {"version": "v1", "by": "self-test only", "date": "2026-10-18"}
    }
    test_classes["revenue-capped"]["pragmatic_oss_floor_usd"] = 1_000_000
    test_classes["revenue-capped"]["approved_defaults"] = {
        "approved-cap": {"version": "1.0", "revenue_cap_usd": 5_000_000, "by": "self-test only", "date": "2026-12-25"},
        "approved-label": {
            "version": "2.x",
            "revenue_cap_usd": 10_000_000,
            "ai_label_required": True,
            "by": "self-test only",
            "date": "2026-12-25",
        },
        "approved-attr": {
            "version": "1.0",
            "revenue_cap_usd": 1_000_000,
            "attribution_required": True,
            "by": "self-test only",
            "date": "2026-12-25",
        },
    }
    failed = 0
    for entry, want in cases:
        got = decide(entry, test_classes)
        if got != want:
            failed += 1
            print(f"FAIL {entry}: got {got}, want {want}")
    shipped = classes.get("use-restricted", {}).get("approved_defaults", {})
    if not isinstance(shipped, dict):
        failed += 1
        print("FAIL use-restricted approved_defaults must be an object of licence id to approval record")
    rev_spec = classes.get("revenue-capped", {})
    rev_floor = rev_spec.get("pragmatic_oss_floor_usd")
    rev_approved = rev_spec.get("approved_defaults", {})
    if not _is_nonneg_number(rev_floor) or rev_floor <= 0:
        failed += 1
        print("FAIL revenue-capped pragmatic_oss_floor_usd must be a positive number")
    elif not isinstance(rev_approved, dict):
        failed += 1
        print("FAIL revenue-capped approved_defaults must be an object of licence id to approval record")
    else:
        for lic_id, rec in rev_approved.items():
            if not isinstance(rec, dict):
                failed += 1
                print(f"FAIL revenue-capped approved_defaults[{lic_id!r}] must be an object")
                continue
            for req in ("version", "by", "date"):
                if not isinstance(rec.get(req), str) or not rec.get(req):
                    failed += 1
                    print(f"FAIL revenue-capped approved_defaults[{lic_id!r}] missing non-empty {req!r}")
            cap = rec.get("revenue_cap_usd")
            if not _is_nonneg_number(cap) or cap < rev_floor:
                failed += 1
                print(f"FAIL revenue-capped approved_defaults[{lic_id!r}] revenue_cap_usd {cap!r} below floor {rev_floor!r}")
    for name, spec in classes.items():
        if spec.get("fallback") not in DECISIONS:
            failed += 1
            print(f"FAIL class {name}: fallback {spec.get('fallback')!r} is not one of {DECISIONS}")
    print(f"licence_policy self-test: {failed} failure(s) across {len(cases)} cases and {len(classes)} classes")
    return 1 if failed else 0


if __name__ == "__main__":
    if "--self-test" in sys.argv[1:]:
        sys.exit(_self_test())
    print(__doc__)
    sys.exit(2)
