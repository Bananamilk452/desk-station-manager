"""Path escape rejection, symlinks, output names, job IDs (security-sensitive)."""
from __future__ import annotations

import os
import stat

import pytest

from runner.paths import PathError, check_job_id, check_name, check_rel_path, open_under_root


@pytest.mark.parametrize("rel", [
    "../etc/passwd", "a/../../b.pdf", "/etc/passwd", "a//b.pdf", "./a.pdf", "a/./b.pdf",
    "a\\b.pdf", "a\x00b.pdf", "", "a/", "x/\x1fy.pdf", "a/" + "b" * 256 + ".pdf",
])
def test_rel_path_syntax_rejected(rel):
    with pytest.raises(PathError):
        check_rel_path(rel)


def test_rel_path_ok():
    assert check_rel_path("문서/2026/보고서 v2.pdf") == ["문서", "2026", "보고서 v2.pdf"]


@pytest.mark.parametrize("rel", ["../x.pdf", "/etc/passwd.pdf", "a/../x.pdf", "a\\x.pdf"])
def test_run_rejects_escaping_inputs(env, rel):
    err = env.reject("pdf_read", {"input": rel})
    assert err.code == "INVALID_ARGS"


def test_run_rejects_symlinked_file(env, tmp_path):
    secret = tmp_path / "secret.pdf"
    secret.write_bytes(b"%PDF-1.4 secret")
    os.symlink(secret, env.files / "link.pdf")
    err = env.reject("pdf_read", {"input": "link.pdf"})
    assert err.code == "PATH_REJECTED"


def test_run_rejects_symlinked_directory_component(env, tmp_path):
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "a.pdf").write_bytes(b"%PDF-1.4")
    os.symlink(outside, env.files / "dir")
    err = env.reject("pdf_read", {"input": "dir/a.pdf"})
    assert err.code == "PATH_REJECTED"


def test_run_rejects_symlink_inside_root(env):
    (env.files / "real.pdf").write_bytes(b"%PDF-1.4")
    os.symlink("real.pdf", env.files / "alias.pdf")
    err = env.reject("pdf_read", {"input": "alias.pdf"})
    assert err.code == "PATH_REJECTED"


def test_run_rejects_symlink_in_image_spec_path(env, tmp_path, png):
    os.symlink(env.files / png, env.files / "img" / "evil.png")
    err = env.reject("pdf_create", {"output": "x.pdf", "spec": {
        "elements": [{"type": "image", "path": "img/evil.png"}]}})
    assert err.code == "PATH_REJECTED"


def test_missing_input(env):
    err = env.reject("pdf_read", {"input": "nope.pdf"})
    assert err.code == "INPUT_NOT_FOUND"


def test_directory_as_input_rejected(env):
    (env.files / "d.pdf").mkdir()
    err = env.reject("pdf_read", {"input": "d.pdf"})
    assert err.code == "PATH_REJECTED"


def test_open_under_root_returns_fd(env):
    (env.files / "sub").mkdir()
    (env.files / "sub" / "ok.txt").write_text("hi")
    fd, st = open_under_root(str(env.files), "sub/ok.txt")
    try:
        assert os.read(fd, 10) == b"hi"
        assert st.st_size == 2
    finally:
        os.close(fd)


@pytest.mark.parametrize("name", [
    "../x.pdf", "a/b.pdf", "a\\b.pdf", ".hidden.pdf", "-rf.pdf", "x.pdf.", "x.pdf ",
    "c:x.pdf", "a|b.pdf", "a?.pdf", "a*.pdf", 'a".pdf', "a<b.pdf", "", "x" * 129 + ".pdf",
    "a\nb.pdf", "x.exe", "x.pdf.sh",
])
def test_output_name_rejected(name):
    with pytest.raises(PathError):
        check_name(name, (".pdf",))


def test_output_name_ok():
    assert check_name("보고서 (최종).pdf", (".pdf",)) == "보고서 (최종).pdf"
    assert check_name("REPORT.PDF", (".pdf",)) == "REPORT.PDF"


@pytest.mark.parametrize("name", ["../x.pdf", "a/b.pdf", ".x.pdf", "x.docx"])
def test_run_rejects_bad_output_names(env, name):
    err = env.reject("pdf_create", {"output": name, "spec": {"elements": []}})
    assert err.code == "INVALID_ARGS"


def test_run_rejects_bad_output_dir_name(env):
    (env.files / "a.pdf").write_bytes(b"%PDF-1.4")
    err = env.reject("pdf_page_image", {"input": "a.pdf", "outputDir": "../up"})
    assert err.code == "INVALID_ARGS"


@pytest.mark.parametrize("job", ["short", "../../etc", "a/b/c/d/e", "x" * 65, "abc def12", None, 12345678])
def test_job_id_rejected(job):
    with pytest.raises(PathError):
        check_job_id(job)


def test_run_rejects_bad_job_id(env):
    err = env.reject("pdf_read", {"input": "a.pdf"}, job="../../etc")
    assert err.code == "INVALID_REQUEST"


def test_outputs_land_only_in_job_dir(env):
    resp = env.run_ok("pdf_create", {"output": "only.pdf", "spec": {"elements": [
        {"type": "paragraph", "text": "x"}]}}, job="jobdir0001")
    assert resp["outputs"] == [{"name": "only.pdf", "size": env.out("only.pdf", "jobdir0001").stat().st_size}]
    assert sorted(os.listdir(env.scratch)) == ["jobdir0001"]
    assert sorted(os.listdir(env.scratch / "jobdir0001")) == ["only.pdf"]
    assert stat.S_IMODE(os.stat(env.scratch / "jobdir0001").st_mode) == 0o2770
    assert stat.S_IMODE(os.stat(env.out("only.pdf", "jobdir0001")).st_mode) == 0o660
    # call temp dirs are removed
    assert os.listdir(env.tmp) == []
