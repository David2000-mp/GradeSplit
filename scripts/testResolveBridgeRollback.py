"""
Offline test (fake Resolve objects, nothing is touched in a real project) of electron/resolve_bridge.py:
a send that fails after AddVersion must put the clip back on the user's grade, drop the half-built version,
and never apply a DRX onto the user's original version. Run: python scripts/testResolveBridgeRollback.py
"""
import importlib.util
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("br", os.path.join(HERE, "..", "electron", "resolve_bridge.py"))
br = importlib.util.module_from_spec(spec)
spec.loader.exec_module(br)

passed = failed = 0


def check(cond, msg):
    global passed, failed
    passed, failed = (passed + 1, failed) if cond else (passed, failed + 1)
    print(f"  {'PASS' if cond else 'FAIL'}  {msg}")


class Graph:
    def __init__(self, item, apply_ok):
        self.item, self.apply_ok = item, apply_ok

    def ApplyGradeFromDRX(self, path, mode):
        self.item.applied_on.append(self.item.current)
        return self.apply_ok


class Item:
    def __init__(self, apply_ok=True, add_switches=True, load_works=True):
        self.versions, self.current = ["Versión 1"], "Versión 1"
        self.apply_ok, self.add_switches, self.load_works = apply_ok, add_switches, load_works
        self.applied_on = []

    def GetUniqueId(self): return "id1"
    def GetName(self): return "clip"
    def GetCurrentVersion(self): return {"versionName": self.current}
    def GetVersionNameList(self, t): return list(self.versions)

    def AddVersion(self, name, t):
        self.versions.append(name)
        if self.add_switches:
            self.current = name
        return True

    def LoadVersionByName(self, name, t):
        if name in self.versions and (self.load_works or name == "Versión 1"):
            self.current = name
            return True
        return False

    def DeleteVersionByName(self, name, t):
        if name == self.current or name not in self.versions:
            return False
        self.versions.remove(name)
        return True

    def GetNodeGraph(self): return Graph(self, self.apply_ok)


def run(item):
    br.connect_resolve = lambda: (type("R", (), {"GetProjectManager": lambda s: type("P", (), {
        "GetCurrentProject": lambda s: type("J", (), {"GetCurrentTimeline": lambda s: object()})()})()})(), None)
    br._timeline_video_items = lambda tl: [(1, item)]
    with tempfile.NamedTemporaryFile(suffix=".drx", delete=False) as f:
        f.write(b"x")
    try:
        return br.cmd_apply_drx_item({"itemId": "id1", "drxPath": f.name, "versionName": "GS_PG"})
    finally:
        os.unlink(f.name)


print("apply_drx_item rollback")
it = Item()
r = run(it)
check(r["ok"] and it.current == "GS_PG" and it.versions == ["Versión 1", "GS_PG"], "success: clip on the new GS_PG version, original kept")

it = Item(apply_ok=False)
r = run(it)
check(not r["ok"] and it.current == "Versión 1" and it.versions == ["Versión 1"], "DRX rejected: back on the original, half-built version deleted")
check(r["activeVersion"] == "Versión 1" and "restaur" in r["error"], "DRX rejected: result reports the original as active")

it = Item(add_switches=False, load_works=False)
r = run(it)
check(not r["ok"] and it.applied_on == [], "new version never became active: DRX is NOT applied onto the original")
check(it.current == "Versión 1" and it.versions == ["Versión 1"], "new version never became active: original untouched, leftover deleted")

print("_abandon_new_version")
it = Item(); it.AddVersion("GS_x", 0)
br._abandon_new_version(it, "Versión 1", "GS_x")
check(it.current == "Versión 1" and it.versions == ["Versión 1"], "returns to previous and deletes the created version")
it = Item(); it.AddVersion("GS_x", 0)
br._abandon_new_version(it, None, "GS_x")
check(it.versions == ["Versión 1", "GS_x"], "unknown previous version: deletes nothing")
it = Item(load_works=False); it.AddVersion("GS_x", 0); it.versions.remove("Versión 1")
br._abandon_new_version(it, "Versión 1", "GS_x")
check("GS_x" in it.versions, "previous version cannot be confirmed active: never deletes")

print(f"\nSUMMARY: {passed} passed, {failed} failed.")
sys.exit(1 if failed else 0)
