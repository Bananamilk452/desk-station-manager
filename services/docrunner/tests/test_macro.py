"""LibreOffice macros never run (office_convert / soffice wrapper).

The fixture is an .odt whose embedded Basic macro is bound to the document
"OnLoad" event (dom:load) and writes a marker file. A control run (permissive
profile, plain open) proves the fixture really fires; the same open through
our locked profile, and every --convert-to path, must not.
"""
from __future__ import annotations

import os
import pathlib
import shutil
import signal
import subprocess
import sys
import time
import uuid
import zipfile

import pytest

from runner import soffice_wrapper

REAL = soffice_wrapper.REAL_SOFFICE
pytestmark = pytest.mark.skipif(not os.path.exists(REAL), reason="LibreOffice not installed")

PERMISSIVE_XCU = soffice_wrapper.REGISTRY_XCU.replace(
    '<prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value>',
    '<prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>0</value>',
).replace(
    '<prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value>',
    '<prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>false</value>',
).replace(
    "</oor:items>",
    '<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="CheckDocumentEvents" '
    'oor:op="fuse"><value>false</value></prop></item>\n</oor:items>',
)


def make_macro_odt(path: pathlib.Path, marker: pathlib.Path) -> None:
    content = """<?xml version="1.0" encoding="UTF-8"?>
<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
 xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"
 xmlns:script="urn:oasis:names:tc:opendocument:xmlns:script:1.0"
 xmlns:xlink="http://www.w3.org/1999/xlink"
 xmlns:ooo="http://openoffice.org/2004/office" xmlns:dom="http://www.w3.org/2001/xml-events"
 office:version="1.3">
<office:scripts><office:event-listeners>
<script:event-listener script:language="ooo:script" script:event-name="dom:load"
 xlink:href="vnd.sun.star.script:Standard.Module1.Main?language=Basic&amp;location=document" xlink:type="simple"/>
</office:event-listeners></office:scripts>
<office:body><office:text><text:p>매크로 테스트 문서</text:p></office:text></office:body>
</office:document-content>"""
    module = f"""<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE script:module PUBLIC "-//OpenOffice.org//DTD OfficeDocument 1.0//EN" "module.dtd">
<script:module xmlns:script="http://openoffice.org/2000/script" script:name="Module1" script:language="StarBasic">Sub Main
  Dim n As Integer
  n = FreeFile
  Open &quot;{marker}&quot; For Output As #n
  Print #n, &quot;macro ran&quot;
  Close #n
End Sub
</script:module>"""
    lb = """<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE library:library PUBLIC "-//OpenOffice.org//DTD OfficeDocument 1.0//EN" "library.dtd">
<library:library xmlns:library="http://openoffice.org/2000/library" library:name="Standard" library:readonly="false" library:passwordprotected="false">
 <library:element library:name="Module1"/>
</library:library>"""
    lc = """<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE library:libraries PUBLIC "-//OpenOffice.org//DTD OfficeDocument 1.0//EN" "libraries.dtd">
<library:libraries xmlns:library="http://openoffice.org/2000/library" xmlns:xlink="http://www.w3.org/1999/xlink">
 <library:library library:name="Standard" library:link="false"/>
</library:libraries>"""
    manifest = """<?xml version="1.0" encoding="UTF-8"?>
<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3">
 <manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.text"/>
 <manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>
 <manifest:file-entry manifest:full-path="Basic/Standard/Module1.xml" manifest:media-type="text/xml"/>
 <manifest:file-entry manifest:full-path="Basic/Standard/script-lb.xml" manifest:media-type="text/xml"/>
 <manifest:file-entry manifest:full-path="Basic/script-lc.xml" manifest:media-type="text/xml"/>
</manifest:manifest>"""
    with zipfile.ZipFile(path, "w") as z:
        z.writestr(zipfile.ZipInfo("mimetype"), "application/vnd.oasis.opendocument.text",
                   compress_type=zipfile.ZIP_STORED)
        z.writestr("content.xml", content, compress_type=zipfile.ZIP_DEFLATED)
        z.writestr("Basic/Standard/Module1.xml", module, compress_type=zipfile.ZIP_DEFLATED)
        z.writestr("Basic/Standard/script-lb.xml", lb, compress_type=zipfile.ZIP_DEFLATED)
        z.writestr("Basic/script-lc.xml", lc, compress_type=zipfile.ZIP_DEFLATED)
        z.writestr("META-INF/manifest.xml", manifest, compress_type=zipfile.ZIP_DEFLATED)


@pytest.fixture
def marker_dir():
    # Outside every per-call temp dir so the macro could reach it if it ran.
    d = pathlib.Path("/tmp") / f"macro-{uuid.uuid4().hex}"
    d.mkdir()
    yield d
    shutil.rmtree(d, ignore_errors=True)


def _open_document(cmd: list[str], env: dict, marker: pathlib.Path, wait: float) -> bool:
    """Plain open (not --convert-to): LibreOffice honours the macro config here."""
    proc = subprocess.Popen(cmd, env=env, start_new_session=True,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    deadline = time.monotonic() + wait
    try:
        while time.monotonic() < deadline and not marker.exists():
            time.sleep(0.2)
        return marker.exists()
    finally:
        os.killpg(proc.pid, signal.SIGKILL)
        proc.wait()


def _lo_env(tmp: pathlib.Path) -> dict:
    return {"PATH": "/usr/bin:/bin", "HOME": str(tmp), "TMPDIR": str(tmp),
            "SAL_USE_VCLPLUGIN": "svp", "LANG": "C.UTF-8"}


def test_control_macro_fires_when_macros_are_allowed(tmp_path, marker_dir):
    """Proves the fixture is live: permissive profile + plain open runs the macro."""
    marker = marker_dir / "control-marker"
    doc = tmp_path / "macro.odt"
    make_macro_odt(doc, marker)
    profile = soffice_wrapper.make_profile(str(tmp_path), PERMISSIVE_XCU)
    cmd = [REAL, "-env:UserInstallation=" + pathlib.Path(profile).as_uri(),
           "--headless", "--norestore", "--nologo", str(doc)]
    assert _open_document(cmd, _lo_env(tmp_path), marker, 60), \
        "fixture macro did not fire even with macros enabled"


def test_wrapper_profile_blocks_macro_on_plain_open(tmp_path, marker_dir):
    """Same plain open through our soffice wrapper (locked profile): no macro."""
    marker = marker_dir / "locked-marker"
    doc = tmp_path / "macro.odt"
    make_macro_odt(doc, marker)
    cmd = [sys.executable, "-Es", soffice_wrapper.__file__, str(doc)]
    assert not _open_document(cmd, _lo_env(tmp_path), marker, 15), "macro ran with the locked profile"


def test_convert_mode_never_executes_even_when_allowed(tmp_path, marker_dir):
    """--convert-to loads documents with MacroExecMode NEVER_EXECUTE (second, independent layer)."""
    marker = marker_dir / "convert-marker"
    doc = tmp_path / "macro.odt"
    make_macro_odt(doc, marker)
    profile = soffice_wrapper.make_profile(str(tmp_path), PERMISSIVE_XCU)
    out = tmp_path / "out"
    subprocess.run([REAL, "-env:UserInstallation=" + pathlib.Path(profile).as_uri(),
                    "--headless", "--norestore", "--convert-to", "pdf", "--outdir", str(out), str(doc)],
                   env=_lo_env(tmp_path), timeout=120, check=False, capture_output=True)
    assert (out / "macro.pdf").exists()
    time.sleep(1)
    assert not marker.exists()


def test_office_convert_does_not_run_macros(env, marker_dir):
    marker = marker_dir / "runner-marker"
    make_macro_odt(env.files / "macro.odt", marker)
    resp = env.run_ok("office_convert", {"input": "macro.odt", "output": "macro.pdf", "format": "pdf"})
    assert resp["outputs"][0]["name"] == "macro.pdf"
    assert not marker.exists(), "macro executed during office_convert"


def test_office_convert_odt_to_docx_does_not_run_macros(env, marker_dir):
    marker = marker_dir / "runner-marker-docx"
    make_macro_odt(env.files / "macro.odt", marker)
    env.run_ok("office_convert", {"input": "macro.odt", "output": "macro.docx", "format": "docx"})
    assert not marker.exists()


def test_wrapper_profile_locks_down_macros(tmp_path):
    profile = soffice_wrapper.make_profile(str(tmp_path))
    xcu = (pathlib.Path(profile) / "user" / "registrymodifications.xcu").read_text()
    assert '/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3<' in xcu
    assert '<prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true<' in xcu


def test_wrapper_removes_profile(tmp_path, monkeypatch):
    monkeypatch.setenv("TMPDIR", str(tmp_path))
    rc = soffice_wrapper.main(["--version"])
    assert rc == 0
    assert not [p for p in tmp_path.iterdir() if p.name.startswith("lo-")]
