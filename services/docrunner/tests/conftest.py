from __future__ import annotations

import shutil
from pathlib import Path
from types import SimpleNamespace

import pytest

from runner.execute import Config, RunError, run_tool


class Env(SimpleNamespace):
    def run(self, tool: str, args: dict, job: str = "testjob01") -> dict:
        return run_tool({"tool": tool, "args": args, "jobId": job}, self.cfg)

    def run_ok(self, tool: str, args: dict, job: str = "testjob01") -> dict:
        resp = self.run(tool, args, job)
        assert resp["ok"], resp
        return resp

    def reject(self, tool: str, args: dict, job: str = "testjob01") -> RunError:
        with pytest.raises(RunError) as info:
            self.run(tool, args, job)
        return info.value

    def promote(self, name: str, rel: str, job: str = "testjob01") -> str:
        """Copy a scratch output into FILES_ROOT (what the gateway would do)."""
        dest = self.files / rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(self.scratch / job / name, dest)
        return rel

    def out(self, name: str, job: str = "testjob01") -> Path:
        return self.scratch / job / name


@pytest.fixture
def env(tmp_path: Path) -> Env:
    files, scratch, tmp = tmp_path / "files", tmp_path / "scratch", tmp_path / "tmp"
    for d in (files, scratch, tmp):
        d.mkdir()
    cfg = Config(files_root=str(files), scratch_root=str(scratch), tmp_root=str(tmp))
    return Env(files=files, scratch=scratch, tmp=tmp, cfg=cfg)


@pytest.fixture
def png(env: Env) -> str:
    from PIL import Image
    path = env.files / "img" / "logo.png"
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.new("RGB", (40, 20), (200, 30, 30)).save(path)
    return "img/logo.png"
