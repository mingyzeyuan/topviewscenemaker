"""scripts/home and the packaged runtime: what the F: deploy relies on."""
from __future__ import annotations

import importlib.util
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
DIRECTOR_CLI = ROOT / "editor" / "packages" / "director-cli"


def test_stage_runtime_stages_director_renderer(tmp_path: Path) -> None:
    if not (ROOT / "editor" / "packages" / "builder" / "dist").is_dir():
        pytest.skip("builder dist missing: run the builder build first")
    node = shutil.which("node")
    assert node, "node is required"
    out = tmp_path / "_runtime"
    result = subprocess.run(
        [node, str(DIRECTOR_CLI / "scripts" / "stage-runtime.mjs"), str(out)],
        capture_output=True, text=True, encoding="utf-8", cwd=ROOT, check=False,
    )
    assert result.returncode == 0, result.stderr
    staged = out / "director-cli"
    for name in ("cli.mjs", "directorExport.mjs", "mediaUrl.mjs"):
        assert (staged / name).is_file(), name
    headless = [p for p in staged.rglob("index.mjs") if p.parent.name == "headless"]
    assert headless, "builder headless/index.mjs not staged"


def _deploy():
    spec = importlib.util.spec_from_file_location("home_deploy", ROOT / "scripts" / "home" / "deploy.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_running_studio_guard(tmp_path: Path) -> None:
    deploy = _deploy()
    processes = [
        (11, r'"C:\Program Files\nodejs\node.exe" '
             r'"f:\topview\app\venv\Lib\site-packages\topview_3d_cli\_runtime\studio\server.js"'),
        (12, r'node C:\Users\me\topview-fork\editor\apps\studio\node_modules\next\dist\bin\next dev --port 3002'),
        (13, r'"C:\Program Files\nodejs\node.exe" F:\Topview\appx\server.js'),
        (14, r'python deploy.py --check F:\Topview\app\venv'),
        (15, ""),
    ]
    assert deploy.running_from(processes, Path(r"F:\Topview\app"), exclude={14}) == [11]

    (tmp_path / "app").mkdir()
    before = sorted(p.name for p in tmp_path.iterdir())
    result = subprocess.run([sys.executable, str(ROOT / "scripts" / "home" / "deploy.py"), "--rollback",
                             "--home", str(tmp_path)], capture_output=True, text=True, encoding="utf-8", check=False)
    assert result.returncode != 0, result.stdout
    assert sorted(p.name for p in tmp_path.iterdir()) == before


def test_env_template() -> None:
    text = _deploy().render_env(r"F:\Topview")
    names = re.findall(r'^set "([A-Z0-9_]+)=', text, flags=re.M)
    assert sorted(names) == sorted([
        "TOPVIEW_HOME", "TOPVIEW3D_HOME", "TOPVIEW3D_RUNTIME", "TOPVIEW3D_DRAFTS_DIR", "TOPVIEW3D_PYTHON",
        "TOPVIEW3D_BUILTIN_ASSETS", "TOPVIEW3D_NODE", "PLAYWRIGHT_BROWSERS_PATH", "PYTHONUTF8",
        "NEXT_TELEMETRY_DISABLED",
    ])
    assert r'set "TOPVIEW_HOME=F:\Topview"' in text and 'set "TOPVIEW3D_RUNTIME=packaged"' in text
    assert 'set "TOPVIEW3D_HOME=%TOPVIEW_HOME%"' in text
    assert "@HOME@" not in text and "\r\n" in text
    for banned in ("TOPVIEW3D_PROJECTS", "TOPVIEW_BRIDGE_PORT", "PORT"):
        assert banned not in names
    # The cache comes from settings.json; an env value would mask it (Phase 8).
    assert not re.search(r"TOPVIEW3D_(CACHE|PROJECTS|EXPORTS|INBOX|TEMPLATES|LIBRARY)_DIR", text)
    deploy = _deploy()
    env = deploy.smoke_env({"TOPVIEW3D_EXPORTS_DIR": "x"}, deploy.env_values(text), Path("smoke-cache"))
    assert "TOPVIEW3D_HOME" not in env and "TOPVIEW3D_EXPORTS_DIR" not in env
    assert env["TOPVIEW3D_CACHE_DIR"] == "smoke-cache" and env["TOPVIEW_HOME"] == r"F:\Topview"
    for name in ("topview-env.cmd", "Topview.cmd", "topview-3d-cli.cmd"):
        attr = subprocess.run(["git", "check-attr", "eol", "--", f"scripts/home/{name}"], cwd=ROOT,
                              capture_output=True, text=True, check=True).stdout
        assert attr.strip().endswith("eol: crlf"), attr


def _migrate():
    spec = importlib.util.spec_from_file_location("home_migrate", ROOT / "scripts" / "home" / "migrate.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_normalise_ignores_only_path_fields() -> None:
    norm = _migrate().normalise
    old, new = r"C:\Users\me\topview-demos\demo", r"F:\Topview\projects\demo"

    def payload(root: str, sequence: int) -> dict:
        return {
            "ok": True, "project": root, "sceneSequence": sequence,
            "store": {"stateDirectory": root + r"\.topview-3d", "files": 4},
            "notes": [f"wrote {root}\.topview-3d\document.json", "plain"],
        }

    assert norm(payload(old, 7), old) == norm(payload(new, 7), new)
    assert norm(payload(old, 7), old) != norm(payload(new, 8), new)
