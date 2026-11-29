#!/usr/bin/env python3
"""Copy the demo scenes to the Topview home (D-03), verify every entry, pre-register the projects; fork-only.

    set TOPVIEW3D_CACHE_DIR=F:\\Topview\\cache & set PYTHONUTF8=1
    F:/Topview/app/venv/Scripts/python.exe scripts/home/migrate.py plan|copy|verify|register
        --src <demo scenes folder> [--dst F:\\Topview\\projects] [--report-dir <cache>\\migration]

plan      classify every top-level entry (project / folder / file), print counts and predicted ids; writes nothing.
copy      copy each entry with copy2; an entry whose destination exists is recorded as "exists" and not touched.
verify    tree hash (sorted relpath + bytes) on both sides, and for projects `project status`, `director show`,
          `director lint` compared after dropping `project` / `stateDirectory` and the root path; writes
          report-<stamp>.json and idmap-<stamp>.md (then report.json / idmap.md as the latest). Exit 1 on any difference.
register  register_studio_project for each project of report.json in the TOPVIEW3D_CACHE_DIR registry.
Never writes into --src and never deletes anything.
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

from topview_3d_cli.local_studio import project_registry_path, register_studio_project, studio_project_id

DEFAULT_DST = r"F:\Topview\projects"
COMPARE_COMMANDS = (("project", "status"), ("director", "show"), ("director", "lint"))
PATH_KEYS = ("project", "stateDirectory")
STUDIO_URL = "http://127.0.0.1:3002/?project="


def normalise(obj: Any, root: str) -> Any:
    """Drop the path-only keys recursively and spell the project root as <ROOT>."""
    if isinstance(obj, dict):
        return {k: normalise(v, root) for k, v in obj.items() if k not in PATH_KEYS}
    if isinstance(obj, list):
        return [normalise(v, root) for v in obj]
    return obj.replace(root, "<ROOT>") if isinstance(obj, str) else obj


def classify(path: Path) -> str:
    if path.is_symlink():
        raise SystemExit(f"refusing symlink entry: {path}")
    if path.is_dir():
        return "project" if (path / ".topview-3d" / "document.json").is_file() else "folder"
    return "file"


def entries(src: Path) -> list[tuple[str, str]]:
    return [(p.name, classify(p)) for p in sorted(src.iterdir(), key=lambda p: p.name.lower())]


def tree_hash(path: Path) -> str:
    """sha256 over sorted (relpath, bytes); folders (empty ones too) count by name."""
    digest = hashlib.sha256()
    if path.is_file():
        items = [(path.name, path)]
    else:
        items = sorted(((p.relative_to(path).as_posix(), p) for p in path.rglob("*")), key=lambda item: item[0])
    for rel, item in items:
        if item.is_dir():
            digest.update(b"D\0" + rel.encode("utf-8") + b"\0")
            continue
        data = item.read_bytes()
        digest.update(b"F\0" + rel.encode("utf-8") + b"\0" + str(len(data)).encode() + b"\0")
        digest.update(data)
    return digest.hexdigest()


def run_cli(command: tuple[str, ...], root: Path) -> tuple[int, Any]:
    env = {**os.environ, "PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8"}
    result = subprocess.run([sys.executable, "-m", "topview_3d_cli", *command, str(root)], capture_output=True,
                            text=True, encoding="utf-8", env=env, check=False)
    for text in (result.stdout, result.stderr):
        try:
            data = json.loads(text)
        except ValueError:
            continue
        return result.returncode, normalise(data, str(root))
    return result.returncode, {"stdout": result.stdout[-2000:], "stderr": result.stderr[-2000:]}


def compare_project(src: Path, dst: Path) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for command in COMPARE_COMMANDS:
        src_rc, src_json = run_cli(command, src)
        dst_rc, dst_json = run_cli(command, dst)
        equal = src_rc == dst_rc == 0 and src_json == dst_json
        row: dict[str, Any] = {"equal": equal, "srcRc": src_rc, "dstRc": dst_rc}
        if command == ("director", "lint") and isinstance(dst_json, dict):
            row["lint"] = {k: dst_json[k] for k in ("errors", "warnings", "errorCount", "warningCount") if k in dst_json}
        if not equal:
            row["src"], row["dst"] = src_json, dst_json
        out[" ".join(command)] = row
    return out


def cmd_plan(args: argparse.Namespace) -> int:
    rows = entries(args.src)
    counts = {kind: sum(1 for _, k in rows if k == kind) for kind in ("project", "folder", "file")}
    print(f"src {args.src}  dst {args.dst}")
    print(f"entries {len(rows)}: projects {counts['project']}, folders {counts['folder']}, files {counts['file']}")
    for name, kind in rows:
        line = f"  {kind:8} {name}"
        if kind == "project":
            line += (f"  {studio_project_id((args.src / name).resolve())}"
                     f" -> {studio_project_id((args.dst / name).resolve())}")
        if (args.dst / name).exists():
            line += "  [destination exists]"
        print(line)
    return 0


def cmd_copy(args: argparse.Namespace) -> int:
    args.dst.mkdir(parents=True, exist_ok=True)
    started = time.monotonic()
    result = {"copied": [], "exists": []}
    for name, kind in entries(args.src):
        source, target = args.src / name, args.dst / name
        if target.exists() or target.is_symlink():
            result["exists"].append(name)
            continue
        if kind == "file":
            shutil.copy2(source, target)
        else:
            shutil.copytree(source, target, copy_function=shutil.copy2)  # dirs_exist_ok=False: never merges
        result["copied"].append(name)
    result["seconds"] = round(time.monotonic() - started, 1)
    print(json.dumps(result, indent=2))
    return 1 if result["exists"] else 0


def _idmap(report: dict[str, Any]) -> str:
    lines = [f"# Topview scene migration id map ({report['createdAt']})", "",
             f"From `{report['src']}` to `{report['dst']}`. The C: originals are unchanged.", "",
             "| Folder | Old id (C:) | New id (F:) | New URL |", "|---|---|---|---|"]
    for e in report["entries"]:
        if e["kind"] == "project":
            lines.append(f"| {e['name']} | {e['oldId']} | {e['newId']} | {e['url']} |")
    for kind, title in (("folder", "Plain folders (copied, not projects)"), ("file", "Loose files (copied)")):
        lines += ["", f"## {title}", ""]
        lines += [f"- {e['name']}" + ("" if e["equal"] else " (DIFFERS)") for e in report["entries"] if e["kind"] == kind]
    return "\n".join(lines) + "\n"


def cmd_verify(args: argparse.Namespace) -> int:
    stamp = dt.datetime.now().astimezone()
    report: dict[str, Any] = {"createdAt": stamp.isoformat(timespec="seconds"), "src": str(args.src),
                              "dst": str(args.dst), "entries": []}
    for name, kind in entries(args.src):
        source, target = args.src / name, args.dst / name
        entry: dict[str, Any] = {"name": name, "kind": kind, "srcHash": tree_hash(source),
                                 "dstHash": tree_hash(target) if target.exists() else None}
        equal = entry["srcHash"] == entry["dstHash"]
        if kind == "project" and target.exists():
            entry["compare"] = compare_project(source.resolve(), target.resolve())
            equal = equal and all(row["equal"] for row in entry["compare"].values())
            entry["oldId"] = studio_project_id(source.resolve())
            entry["newId"] = studio_project_id(target.resolve())
            entry["url"] = STUDIO_URL + entry["newId"]
        entry["equal"] = equal
        report["entries"].append(entry)
        print(f"  {'ok ' if equal else 'BAD'} {kind:8} {name}", flush=True)
    args.report_dir.mkdir(parents=True, exist_ok=True)
    tag = stamp.strftime("%Y%m%d-%H%M%S")
    report_text = json.dumps(report, ensure_ascii=False, indent=2) + "\n"
    for stamped, latest, text in ((f"report-{tag}.json", "report.json", report_text),
                                  (f"idmap-{tag}.md", "idmap.md", _idmap(report))):
        with open(args.report_dir / stamped, "x", encoding="utf-8") as handle:  # earlier reports never overwritten
            handle.write(text)
        shutil.copyfile(args.report_dir / stamped, args.report_dir / latest)
    bad = [e["name"] for e in report["entries"] if not e["equal"]]
    print(f"report {args.report_dir / f'report-{tag}.json'}; {len(report['entries']) - len(bad)} equal, "
          f"{len(bad)} differ {bad}")
    return 1 if bad else 0


def cmd_register(args: argparse.Namespace) -> int:
    if not os.environ.get("TOPVIEW3D_CACHE_DIR"):
        raise SystemExit("TOPVIEW3D_CACHE_DIR must be set (refusing to write the default user cache)")
    report = json.loads((args.report_dir / "report.json").read_text(encoding="utf-8"))
    bad = [e["name"] for e in report["entries"] if not e["equal"]]
    if bad:
        raise SystemExit(f"report has differing entries, not registering: {bad}")
    wanted = [str((Path(report["dst"]) / e["name"]).resolve()) for e in report["entries"] if e["kind"] == "project"]
    for path in wanted:
        register_studio_project(Path(path))
    registry = project_registry_path()
    present = {line.strip() for line in registry.read_text(encoding="utf-8").splitlines() if line.strip()}
    missing = [p for p in wanted if p not in present]
    print(json.dumps({"registry": str(registry), "registered": len(wanted), "missing": missing,
                      "other": sorted(present - set(wanted))}, indent=2))
    return 1 if missing else 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("command", choices=("plan", "copy", "verify", "register"))
    parser.add_argument("--src", type=Path, required=True)
    parser.add_argument("--dst", type=Path, default=Path(DEFAULT_DST))
    parser.add_argument("--report-dir", type=Path, default=None)
    args = parser.parse_args(argv)
    if args.report_dir is None:
        cache = os.environ.get("TOPVIEW3D_CACHE_DIR")
        if not cache and args.command in ("verify", "register"):
            raise SystemExit("set TOPVIEW3D_CACHE_DIR or pass --report-dir")
        args.report_dir = Path(cache or ".") / "migration"
    src, dst = args.src.resolve(), args.dst.resolve()
    if src == dst or src in dst.parents or dst in src.parents:
        raise SystemExit(f"--src and --dst must not contain each other: {src} {dst}")
    return {"plan": cmd_plan, "copy": cmd_copy, "verify": cmd_verify, "register": cmd_register}[args.command](args)


if __name__ == "__main__":
    sys.exit(main())
