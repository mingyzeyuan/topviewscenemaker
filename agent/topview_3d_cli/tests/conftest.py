"""Every test starts without a settings home, so no test reads a real settings.json."""
from __future__ import annotations

import pytest

SETTINGS_ENV = ("TOPVIEW3D_HOME", "TOPVIEW3D_PROJECTS_DIR", "TOPVIEW3D_EXPORTS_DIR", "TOPVIEW3D_INBOX_DIR",
                "TOPVIEW3D_TEMPLATES_DIR", "TOPVIEW3D_LIBRARY_DIR")


@pytest.fixture(autouse=True)
def _no_settings_home(monkeypatch: pytest.MonkeyPatch) -> None:
    # TOPVIEW3D_CACHE_DIR stays: existing tests set it themselves.
    for name in SETTINGS_ENV:
        monkeypatch.delenv(name, raising=False)
