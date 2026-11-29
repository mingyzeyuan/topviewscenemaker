"""Settings: one folder rule (shared case table with Studio), read on every call; `settings set` validates and backs up."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from topview_3d_cli import local_settings
from topview_3d_cli.local_cli import main
from topview_3d_cli.local_errors import LocalProjectError
from topview_3d_cli.local_studio import studio_project_id
from topview_3d_cli.runtime import _platform_cache_dir, user_cache_dir

CASES = json.loads((Path(__file__).parent / "fixtures" / "settings-cases.json").read_text(encoding="utf-8"))


def _fill(value, home: Path, tmp: Path):
    if isinstance(value, str):
        return value.replace("{home}", home.as_posix()).replace("{tmp}", tmp.as_posix())
    if isinstance(value, dict):
        return {name: _fill(item, home, tmp) for name, item in value.items()}
    return value


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_cases(case, tmp_path, monkeypatch):
    home = tmp_path / "home"
    home.mkdir()
    for name in (local_settings.HOME_ENV, *local_settings.FOLDER_ENV.values()):
        monkeypatch.delenv(name, raising=False)
    for name, value in case["env"].items():
        monkeypatch.setenv(name, _fill(value, home, tmp_path))
    if case["home"]:
        monkeypatch.setenv(local_settings.HOME_ENV, str(home))
    if isinstance(case["file"], str):
        (home / "settings.json").write_text(case["file"], encoding="utf-8")
    elif case["file"] is not None:
        (home / "settings.json").write_text(json.dumps(_fill(case["file"], home, tmp_path)), encoding="utf-8")
    for name, expected in case["expect"].items():
        if "error" in expected:
            with pytest.raises(LocalProjectError) as caught:
                local_settings.folder(name)
            assert caught.value.code == expected["error"], name
            continue
        path, source = local_settings.folder(name)
        assert source == expected["source"], name
        want = expected["path"]
        assert (path is None) == (want is None), name
        if want is not None:
            assert path.resolve() == Path(_fill(want, home, tmp_path)).resolve(), name


def test_user_cache_dir_follows_settings(tmp_path, monkeypatch):
    monkeypatch.delenv("TOPVIEW3D_CACHE_DIR", raising=False)
    assert user_cache_dir() == _platform_cache_dir()
    monkeypatch.setenv("TOPVIEW3D_HOME", str(tmp_path))
    (tmp_path / "settings.json").write_text(json.dumps({"version": 1, "cache": "c2"}), encoding="utf-8")
    assert user_cache_dir() == tmp_path / "c2"
    (tmp_path / "settings.json").write_text("not json", encoding="utf-8")
    assert user_cache_dir() == tmp_path / "cache"
    assert local_settings.settings_check()["ok"] is False


@pytest.fixture
def home(tmp_path, monkeypatch):
    root = tmp_path / "home"
    root.mkdir()
    monkeypatch.delenv("TOPVIEW3D_CACHE_DIR", raising=False)
    monkeypatch.setenv("TOPVIEW3D_HOME", str(root))
    return root


def _same(a, b) -> bool:
    return Path(a).resolve() == Path(b).resolve()


def test_set_writes_backup_and_reports_content(home):
    old = json.dumps({"version": 1, "future": {"x": 1}}).encode("utf-8")
    (home / "settings.json").write_bytes(old)
    (home / "exports").mkdir()
    (home / "exports" / "a.mp4").write_bytes(b"x")
    result = local_settings.settings_set(values={"exports": "out2"}, dry_run=False)
    assert (home / "out2").is_dir() and not (home / "out2" / ".topview-write-probe").exists()
    written = json.loads((home / "settings.json").read_text(encoding="utf-8"))
    assert written == {"version": 1, "future": {"x": 1}, "exports": "out2"}
    assert (home / "settings.json.prev").read_bytes() == old
    [changed] = result["changed"]
    assert changed["name"] == "exports" and changed["oldHasContent"] is True and changed["oldEntries"] == 1
    assert _same(changed["from"], home / "exports") and _same(changed["to"], home / "out2")
    assert result["dryRun"] is False and any("future" in warning for warning in result["warnings"])


def test_set_refuses_bad_folders(home, monkeypatch):
    for value in ("app/x", "inbox", str(home)):
        with pytest.raises(LocalProjectError) as caught:
            local_settings.settings_set(values={"exports": value}, dry_run=False)
        assert caught.value.code == "SETTINGS_FOLDER_INVALID" and caught.value.details["name"] == "exports", value
    assert not (home / "settings.json").exists()
    (home / "settings.json").write_text(json.dumps({"version": 1}), encoding="utf-8")
    (home / "projects" / "scene1" / ".topview-3d").mkdir(parents=True)
    (home / "projects" / "scene1" / ".topview-3d" / "metadata.json").write_text("{}", encoding="utf-8")
    result = local_settings.settings_set(values={"projects": "p2"}, dry_run=True)
    assert result["dryRun"] is True and [item["name"] for item in result["changed"]] == ["projects"]
    assert not (home / "p2").exists() and not (home / "settings.json.prev").exists()
    assert not (home / "cache" / "studio" / "projects.txt").exists()
    assert json.loads((home / "settings.json").read_text(encoding="utf-8")) == {"version": 1}
    monkeypatch.delenv("TOPVIEW3D_HOME")
    with pytest.raises(LocalProjectError) as caught:
        local_settings.settings_set(values={"exports": "x"}, dry_run=True)
    assert caught.value.code == "SETTINGS_HOME_UNSET"


def test_set_cache_needs_restart(home):
    result = local_settings.settings_set(values={"cache": "cache2"}, dry_run=False)
    assert result["restartRequired"] is True and result["notes"]
    assert (home / "cache2").is_dir()


def test_projects_change_registers_old_projects(home, tmp_path, monkeypatch):
    monkeypatch.setenv("TOPVIEW3D_CACHE_DIR", str(tmp_path / "cache"))
    scene = home / "projects" / "scene1"
    (scene / ".topview-3d").mkdir(parents=True)
    (scene / ".topview-3d" / "metadata.json").write_text("{}", encoding="utf-8")
    (home / "projects" / "not-a-scene").mkdir()
    local_settings.settings_set(values={"projects": "p2"}, dry_run=False)
    registered = (tmp_path / "cache" / "studio" / "projects.txt").read_text(encoding="utf-8").splitlines()
    assert [Path(line).name for line in registered] == ["scene1"] and _same(registered[0], scene)


def _cli(capsys, *argv: str) -> tuple[int, dict]:
    code = main(list(argv))
    out, err = capsys.readouterr()
    return code, json.loads(out if code == 0 else err)


def test_init_bare_name(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("TOPVIEW3D_PROJECTS_DIR", str(tmp_path / "p"))
    monkeypatch.setenv("TOPVIEW3D_CACHE_DIR", str(tmp_path / "c"))
    code, result = _cli(capsys, "project", "init", "demo")
    target = tmp_path / "p" / "demo"
    assert code == 0 and (target / ".topview-3d").is_dir()
    assert _same(result["projectsFolder"], tmp_path / "p") and result["projectId"] == studio_project_id(target)
    assert result["url"].endswith(f"/?project={result['projectId']}")
    registered = (tmp_path / "c" / "studio" / "projects.txt").read_text(encoding="utf-8").splitlines()
    assert [Path(line).name for line in registered] == ["demo"]
    code, error = _cli(capsys, "project", "init", "demo")
    assert (code, error["code"], error["details"]["reason"]) == (2, "PROJECT_EXISTS", "project")
    code, error = _cli(capsys, "project", "init", "demo", "--force")
    assert (code, error["code"]) == (2, "USAGE_INVALID")
    for name in ("a<b", "CON"):
        code, error = _cli(capsys, "project", "init", name)
        assert (code, error["code"]) == (2, "PROJECT_NAME_INVALID")


def test_init_bare_name_without_projects_folder(tmp_path, monkeypatch, capsys):
    monkeypatch.chdir(tmp_path)
    code, result = _cli(capsys, "project", "init", "demo")
    assert code == 0 and (tmp_path / "demo" / ".topview-3d").is_dir() and "projectsFolder" not in result
