#!/usr/local/bin/python3 -Es
"""`soffice` wrapper installed first on PATH as /opt/docrunner/bin/soffice.

Every LibreOffice start (office_convert, and the vendored pptx_render.py /
xlsx_recalc.py which call plain `soffice`) gets:
- a fresh user profile in $TMPDIR (-env:UserInstallation), removed afterwards,
- a registrymodifications.xcu written *before* launch that sets macro
  security to "very high" and disables macro execution entirely, and turns
  off link updates on load,
- --headless --norestore --nologo --nodefault --nolockcheck.
"""
from __future__ import annotations

import os
import pathlib
import shutil
import subprocess
import sys
import tempfile

REAL_SOFFICE = os.environ.get("DOCRUNNER_REAL_SOFFICE", "/usr/lib/libreoffice/program/soffice")

# org.openoffice.Office.Common/Security/Scripting:
#   MacroSecurityLevel     3 = very high (only macros from trusted locations; none are configured)
#   DisableMacrosExecution true = never run macros, regardless of level/signature
#   BlockUntrustedRefererLinks true
# org.openoffice.Office.Calc/Content/Update/Link      1 = never update links on load
# org.openoffice.Office.Writer/Content/Update/Link    2 = never update links on load
REGISTRY_XCU = """<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="BlockUntrustedRefererLinks" oor:op="fuse"><value>true</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="SecureURL" oor:op="fuse"><value/></prop></item>
<item oor:path="/org.openoffice.Office.Calc/Content/Update"><prop oor:name="Link" oor:op="fuse"><value>1</value></prop></item>
<item oor:path="/org.openoffice.Office.Writer/Content/Update"><prop oor:name="Link" oor:op="fuse"><value>2</value></prop></item>
</oor:items>
"""

FORCED = ["--headless", "--norestore", "--nologo", "--nodefault", "--nolockcheck"]


def make_profile(base: str, xcu: str = REGISTRY_XCU) -> str:
    profile = tempfile.mkdtemp(prefix="lo-", dir=base)
    user = os.path.join(profile, "user")
    os.makedirs(user)
    with open(os.path.join(user, "registrymodifications.xcu"), "w", encoding="utf-8") as fh:
        fh.write(xcu)
    return profile


def main(argv: list[str]) -> int:
    base = os.environ.get("TMPDIR") or "/tmp"
    profile = make_profile(base)
    try:
        passthrough = [a for a in argv
                       if a not in FORCED and not a.startswith("-env:UserInstallation=")]
        cmd = [REAL_SOFFICE, "-env:UserInstallation=" + pathlib.Path(profile).as_uri(),
               *FORCED, *passthrough]
        env = dict(os.environ)
        env.setdefault("HOME", profile)
        env["SAL_USE_VCLPLUGIN"] = "svp"
        return subprocess.run(cmd, env=env, check=False).returncode
    finally:
        shutil.rmtree(profile, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
