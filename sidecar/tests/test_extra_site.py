"""The DA3 pack is appended after the interpreter's packages, never before."""

import os

from monocle_sidecar.extra_site import ENV, add_extra_site


def test_adds_each_existing_folder_in_order(tmp_path):
    first, second = tmp_path / "a", tmp_path / "b"
    first.mkdir()
    second.mkdir()
    added: list[str] = []
    result = add_extra_site({ENV: f"{first}{os.pathsep}{second}"}, added.append)
    assert added == [str(first), str(second)]
    assert result == added


def test_skips_missing_folders_and_an_unset_variable(tmp_path):
    added: list[str] = []
    assert add_extra_site({ENV: str(tmp_path / "gone")}, added.append) == []
    assert add_extra_site({}, added.append) == []
    assert added == []


def test_appends_after_the_interpreters_own_packages(tmp_path, monkeypatch):
    import sys

    monkeypatch.setattr(sys, "path", list(sys.path))
    before = list(sys.path)
    add_extra_site({ENV: str(tmp_path)})
    assert sys.path[: len(before)] == before
    assert sys.path[-1] == str(tmp_path)
