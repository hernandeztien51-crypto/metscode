#!/usr/bin/env python3
"""Build Metscode's Android app (APK) without the Android SDK or Gradle.

Needs only a JDK and three jars from Maven Central:
  ANDROID_ALL  org.robolectric:android-all  (the Android class library, used as android.jar)
  DX_JAR       com.jakewharton.android.repackaged:dalvik-dx  (class files -> classes.dex)
  APKSIG_JAR   com.android.tools.build:apksig  (APK signature scheme v2)

It writes the binary AndroidManifest.xml and resources.arsc itself (both small and fixed), draws the
icon, zips with resources.arsc stored and 4-byte aligned, then signs with a key kept outside the repo
(KEYSTORE, made on first run), so every later build installs as an update over the last one.

  python3 tools/build.py --out metscode.apk
"""
import argparse
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import zipfile
import zlib
import math

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.join(HERE, "..", "app")

PACKAGE = "com.metscode.app"
VERSION_NAME = "0.8.0"
VERSION_CODE = 8
MIN_SDK = 26
TARGET_SDK = 34

ANDROID_NS = "http://schemas.android.com/apk/res/android"
# Attribute resource ids, from android.R$attr in the Android 14 class library.
ATTR = {
    "theme": 0x01010000,
    "label": 0x01010001,
    "icon": 0x01010002,
    "name": 0x01010003,
    "exported": 0x01010010,
    "launchMode": 0x0101001D,
    "configChanges": 0x0101001F,
    "minSdkVersion": 0x0101020C,
    "versionCode": 0x0101021B,
    "versionName": 0x0101021C,
    "windowSoftInputMode": 0x0101022B,
    "targetSdkVersion": 0x01010270,
    "allowBackup": 0x01010280,
    "hardwareAccelerated": 0x010102D3,
    "usesCleartextTraffic": 0x010104EC,
}
THEME_MATERIAL_NO_ACTION_BAR = 16974382
ICON_ID = 0x7F010000  # drawable/icon, from the resources.arsc written below

T_REF, T_STRING, T_INT_DEC, T_INT_HEX, T_BOOL = 0x01, 0x03, 0x10, 0x11, 0x12


# ---------------------------------------------------------------- string pools
def string_pool(strings):
    """A ResStringPool chunk in UTF-16."""
    data = b""
    offsets = []
    for s in strings:
        offsets.append(len(data))
        u = s.encode("utf-16-le")
        n = len(u) // 2
        if n > 0x7FFF:
            raise ValueError("string too long")
        data += struct.pack("<H", n) + u + b"\x00\x00"
    while len(data) % 4:
        data += b"\x00"
    header_size = 28
    strings_start = header_size + 4 * len(strings)
    size = strings_start + len(data)
    head = struct.pack("<HHIIIIII", 0x0001, header_size, size, len(strings), 0, 0, strings_start, 0)
    return head + b"".join(struct.pack("<I", o) for o in offsets) + data


# ---------------------------------------------------------------- binary XML
class Element:
    def __init__(self, name, attrs=None, children=None):
        self.name = name
        self.attrs = attrs or []  # (ns or None, name, type, value)
        self.children = children or []


def axml(root):
    # attribute names with resource ids first (in the resource map's order), then everything else
    res_names = []
    other = []

    def walk(e):
        for ns, name, _t, _v in e.attrs:
            if ns == ANDROID_NS:
                if name not in res_names:
                    res_names.append(name)
            elif name not in other:
                other.append(name)
        if e.name not in other:
            other.append(e.name)
        for c in e.children:
            walk(c)

    walk(root)
    res_names.sort(key=lambda n: ATTR[n])

    def values(e):
        for _ns, _n, t, v in e.attrs:
            if t == T_STRING and v not in other and v not in res_names:
                other.append(v)
        for c in e.children:
            values(c)

    values(root)
    for s in ("android", ANDROID_NS):
        if s not in other:
            other.append(s)
    strings = res_names + [s for s in other if s not in res_names]
    idx = {s: i for i, s in enumerate(strings)}

    chunks = []
    resmap = b"".join(struct.pack("<I", ATTR[n]) for n in res_names)
    chunks.append(struct.pack("<HHI", 0x0180, 8, 8 + len(resmap)) + resmap)
    NONE = 0xFFFFFFFF
    chunks.append(struct.pack("<HHIII", 0x0100, 16, 24, 1, NONE) + struct.pack("<II", idx["android"], idx[ANDROID_NS]))

    line = [1]

    def emit(e):
        line[0] += 1
        attrs = []
        for ns, name, t, v in e.attrs:
            nsi = idx[ns] if ns else NONE
            if t == T_STRING:
                raw, data = idx[v], idx[v]
            elif t == T_BOOL:
                raw, data = NONE, 0xFFFFFFFF if v else 0
            else:
                raw, data = NONE, v & 0xFFFFFFFF
            attrs.append((ATTR.get(name, 0xFFFFFFFF) if ns else 0xFFFFFFFF, struct.pack("<IIIHBBI", nsi, idx[name], raw, 8, 0, t, data)))
        # aapt orders attributes by resource id, plain (no-namespace) ones last
        attrs.sort(key=lambda a: a[0])
        body = struct.pack("<IIHHHHHH", NONE, idx[e.name], 20, 20, len(attrs), 0, 0, 0) + b"".join(a[1] for a in attrs)
        chunks.append(struct.pack("<HHIII", 0x0102, 16, 16 + len(body), line[0], NONE) + body)
        for c in e.children:
            emit(c)
        chunks.append(struct.pack("<HHIII", 0x0103, 16, 24, line[0], NONE) + struct.pack("<II", NONE, idx[e.name]))

    emit(root)
    chunks.append(struct.pack("<HHIII", 0x0101, 16, 24, line[0], NONE) + struct.pack("<II", idx["android"], idx[ANDROID_NS]))
    body = string_pool(strings) + b"".join(chunks)
    return struct.pack("<HHI", 0x0003, 8, 8 + len(body)) + body


def manifest():
    A = ANDROID_NS
    config = 0x0080 | 0x0020 | 0x0010 | 0x0400 | 0x0800 | 0x0100 | 0x0200 | 0x1000  # orientation, keyboard(Hidden), screenSize, smallestScreenSize, screenLayout, uiMode, density
    activity = Element(
        "activity",
        [
            (A, "name", T_STRING, PACKAGE + ".MainActivity"),
            (A, "exported", T_BOOL, True),
            (A, "launchMode", T_INT_DEC, 2),  # singleTask
            (A, "configChanges", T_INT_HEX, config),
            (A, "windowSoftInputMode", T_INT_HEX, 0x10),  # adjustResize
        ],
        [Element("intent-filter", [], [Element("action", [(A, "name", T_STRING, "android.intent.action.MAIN")]), Element("category", [(A, "name", T_STRING, "android.intent.category.LAUNCHER")])])],
    )
    app = Element(
        "application",
        [
            (A, "label", T_STRING, "Metscode"),
            (A, "icon", T_REF, ICON_ID),
            (A, "theme", T_REF, THEME_MATERIAL_NO_ACTION_BAR),
            (A, "allowBackup", T_BOOL, False),
            (A, "hardwareAccelerated", T_BOOL, True),
            (A, "usesCleartextTraffic", T_BOOL, True),  # http only to 127.0.0.1 (Ollama / metscode web in Termux); Net.java refuses other http
        ],
        [activity],
    )
    root = Element(
        "manifest",
        [(A, "versionCode", T_INT_DEC, VERSION_CODE), (A, "versionName", T_STRING, VERSION_NAME), (None, "package", T_STRING, PACKAGE)],
        [
            Element("uses-sdk", [(A, "minSdkVersion", T_INT_DEC, MIN_SDK), (A, "targetSdkVersion", T_INT_DEC, TARGET_SDK)]),
            Element("uses-permission", [(A, "name", T_STRING, "android.permission.INTERNET")]),
            app,
        ],
    )
    return axml(root)


# ---------------------------------------------------------------- resources.arsc
def arsc():
    """One resource: drawable/icon -> res/drawable-nodpi/icon.png (0x7f010000)."""
    values = string_pool(["res/drawable-nodpi-v4/icon.png"])
    types = string_pool(["drawable"])
    keys = string_pool(["icon"])
    # res1 = how many type chunks follow (aapt2 writes it); one flag word: the value varies by density
    spec = struct.pack("<HHIBBHI", 0x0202, 16, 16 + 4, 1, 0, 1, 1) + struct.pack("<I", 0x00000100)
    config = bytearray(64)
    struct.pack_into("<I", config, 0, 64)
    struct.pack_into("<H", config, 14, 0xFFFF)  # density: nodpi
    header_size = 20 + 64
    entries = struct.pack("<HHI", 8, 0, 0) + struct.pack("<HBBI", 8, 0, T_STRING, 0)
    offsets = struct.pack("<I", 0)
    entries_start = header_size + len(offsets)
    typ = struct.pack("<HHIBBHII", 0x0201, header_size, entries_start + len(entries), 1, 0, 0, 1, entries_start) + bytes(config) + offsets + entries
    name = PACKAGE.encode("utf-16-le").ljust(256, b"\x00")
    pkg_header = 288
    type_off = pkg_header
    key_off = type_off + len(types)
    pkg_body = types + keys + spec + typ
    pkg = struct.pack("<HHII", 0x0200, pkg_header, pkg_header + len(pkg_body), 0x7F) + name + struct.pack("<IIIII", type_off, 1, key_off, 1, 0) + pkg_body
    body = values + pkg
    return struct.pack("<HHII", 0x0002, 12, 12 + len(body), 1) + body


# ---------------------------------------------------------------- icon
def png(w, h, pixel):
    raw = bytearray()
    for y in range(h):
        raw.append(0)
        for x in range(w):
            raw.extend(pixel(x, y))

    def chunk(t, d):
        c = struct.pack(">I", len(d)) + t + d
        return c + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)

    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(bytes(raw), 9)) + chunk(b"IEND", b"")


def icon(size=192):
    """Dark rounded square, an 'M' drawn as a stroked path in Metscode's teal-to-violet gradient."""
    r = size * 0.22
    pts = [(0.24, 0.72), (0.24, 0.30), (0.50, 0.56), (0.76, 0.30), (0.76, 0.72)]
    pts = [(x * size, y * size) for x, y in pts]
    stroke = size * 0.075

    def seg_dist(px, py, a, b):
        ax, ay = a
        bx, by = b
        dx, dy = bx - ax, by - ay
        t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
        return math.hypot(px - (ax + t * dx), py - (ay + t * dy))

    def inside_round(x, y):
        cx = min(max(x, r), size - r)
        cy = min(max(y, r), size - r)
        d = math.hypot(x - cx, y - cy)
        return max(0.0, min(1.0, r - d + 0.5)) if (x < r or x > size - r) and (y < r or y > size - r) else 1.0

    def pixel(x, y):
        px, py = x + 0.5, y + 0.5
        a = inside_round(px, py)
        if a <= 0:
            return (0, 0, 0, 0)
        bg = (13, 17, 23)
        d = min(seg_dist(px, py, pts[i], pts[i + 1]) for i in range(len(pts) - 1))
        cover = max(0.0, min(1.0, stroke / 2 - d + 0.5))
        t = px / size
        fg = (int(45 + (139 - 45) * t), int(212 + (92 - 212) * t), int(191 + (246 - 191) * t))
        c = tuple(int(bg[i] * (1 - cover) + fg[i] * cover) for i in range(3))
        return (c[0], c[1], c[2], int(255 * a))

    return png(size, size, pixel)


# ---------------------------------------------------------------- build
def run(cmd, **kw):
    r = subprocess.run(cmd, capture_output=True, text=True, **kw)
    out = "\n".join(l for l in (r.stdout + r.stderr).splitlines() if not l.startswith("Picked up JAVA_TOOL_OPTIONS"))
    if r.returncode != 0:
        sys.exit(f"failed: {' '.join(cmd)}\n{out}")
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="metscode.apk")
    ap.add_argument("--android-all", default=os.environ.get("ANDROID_ALL"))
    ap.add_argument("--dx", default=os.environ.get("DX_JAR"))
    ap.add_argument("--apksig", default=os.environ.get("APKSIG_JAR"))
    ap.add_argument("--keystore", default=os.environ.get("KEYSTORE", os.path.expanduser("~/.metscode-android.p12")))
    args = ap.parse_args()
    for k in ("android_all", "dx", "apksig"):
        if not getattr(args, k) or not os.path.isfile(getattr(args, k)):
            sys.exit(f"missing --{k.replace('_', '-')} (see the top of this file)")

    work = tempfile.mkdtemp(prefix="metscode-apk-")
    classes = os.path.join(work, "classes")
    os.makedirs(classes)
    srcs = []
    for d, _, fs in os.walk(os.path.join(APP, "java")):
        srcs += [os.path.join(d, f) for f in fs if f.endswith(".java")]
    run(["javac", "--release", "8", "-nowarn", "-Xlint:-options", "-cp", args.android_all, "-d", classes] + srcs)
    dex_dir = os.path.join(work, "dex")
    os.makedirs(dex_dir)
    run(["java", "-cp", args.dx, "com.android.dx.command.Main", "--dex", f"--min-sdk-version={MIN_SDK}", f"--output={dex_dir}/classes.dex", classes])

    unsigned = os.path.join(work, "unsigned.apk")
    with zipfile.ZipFile(unsigned, "w") as z:
        def put(name, data, stored=False):
            info = zipfile.ZipInfo(name, date_time=(2026, 12, 17, 0, 0, 0))
            info.compress_type = zipfile.ZIP_STORED if stored else zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            if stored:
                # Android 11+ needs stored resources.arsc 4-byte aligned (what zipalign does): pad the
                # local header's extra field, in zipalign's own 0xD935 format.
                start = z.fp.tell() + 30 + len(name.encode()) + 6
                pad = (4 - start % 4) % 4
                info.extra = struct.pack("<HHH", 0xD935, 2 + pad, 4) + b"\x00" * pad
            z.writestr(info, data)

        put("AndroidManifest.xml", manifest())
        put("classes.dex", open(f"{dex_dir}/classes.dex", "rb").read())
        put("resources.arsc", arsc(), stored=True)
        put("res/drawable-nodpi-v4/icon.png", icon(), stored=True)
        assets = os.path.join(APP, "assets")
        for d, _, fs in os.walk(assets):
            for f in sorted(fs):
                full = os.path.join(d, f)
                put("assets/" + os.path.relpath(full, assets).replace(os.sep, "/"), open(full, "rb").read())

    signer_dir = os.path.join(work, "signer")
    os.makedirs(signer_dir)
    run(["javac", "-nowarn", "-cp", args.apksig, "-d", signer_dir, os.path.join(HERE, "Sign.java")])
    # apksig 2.x reaches into the JDK's own X.509 classes; newer JDKs must open them to it
    opens = [f"--add-exports=java.base/sun.security.{m}=ALL-UNNAMED" for m in ("x509", "pkcs", "util")]
    out = run(["java"] + opens + ["-cp", f"{signer_dir}{os.pathsep}{args.apksig}", "Sign", args.keystore, unsigned, os.path.abspath(args.out), str(MIN_SDK)])
    print(out.strip())
    shutil.rmtree(work)
    print(f"{args.out}: {os.path.getsize(args.out)} bytes, {PACKAGE} {VERSION_NAME} ({VERSION_CODE}), Android {MIN_SDK}+ (SDK {MIN_SDK})")


if __name__ == "__main__":
    main()
