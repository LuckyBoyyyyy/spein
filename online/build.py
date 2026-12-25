"""Puts the public website together.

  python3 online/build.py <model.onnx> <onnxruntime-web dist folder> <results folder from tests/compare_online.mjs> <output folder>

The model comes from online/make_model.py. The model is cut into 20 MB pieces, because web hosts limit file size.
"""
import hashlib
import json
import shutil
import sys
from datetime import datetime
from pathlib import Path

ROOT, PIECE = Path(__file__).resolve().parent.parent, 20_000_000
PAGE = """<script>window.SPEIN_ONLINE = true</script>
<script type="module" src="app.js"></script>"""
FOOT = """<footer class="foot">Spein is a prototype and makes mistakes. It has not been tested on children or learners. <a href="https://github.com/LuckyBoyyyyy/spein">Code</a> and <a href="licences.txt">credits</a></footer>
"""


def evaluation(folder: Path) -> dict:
    """The accuracy page for the website, from marks made by the browser code itself."""
    clips = [c for f in sorted(folder.glob("js_*.json")) for c in json.loads(f.read_text(encoding="utf-8"))]
    han = lambda t: [c for c in t if "\u3400" <= c <= "\u9fff"]
    rows, kinds = [], {}
    for c in sorted((c for c in clips if c["kind"] == "planted"), key=lambda c: int(c["file"][1:-4])):
        _, char, said_char, said, kind = c["planted"]
        s = c["js"]["syllables"][han(c["text"]).index(char)]
        rows.append({"sentence": c["text"], "char": char, "expected": s["expected"], "said": said, "said_char": said_char, "kind": kind, "status": s["status"],
                     "heard": s["heard"], "caught": s["status"] != "good", "part_named": bool(s["wrong_part"]) and kind in s["wrong_part"]})
        k = kinds.setdefault(kind, {"n": 0, "caught": 0, "part_named": 0})
        k["n"] += 1; k["caught"] += rows[-1]["caught"]; k["part_named"] += rows[-1]["part_named"]

    def alarms(kind):
        flat = [s for c in clips if c["kind"] == kind for s in c["js"]["syllables"]]
        return {"clips": sum(c["kind"] == kind for c in clips), "syllables": len(flat), "flagged": sum(s["status"] != "good" for s in flat)}
    return {"time": datetime.now().astimezone().isoformat(timespec="seconds"), "model": "char-ctc, 4-bit, in the browser",
            "planted": {"n": len(rows), "caught": sum(r["caught"] for r in rows), "part_named": sum(r["part_named"] for r in rows), "by_kind": kinds, "rows": rows},
            "clean": alarms("clean"), "human": alarms("human")}


def main(model, ort, results, out):
    out.mkdir(parents=True)  # must not exist yet, so nothing is overwritten
    for f in ("app.js", "style.css"):
        shutil.copy(ROOT / "web" / f, out)
    for f in ("engine.js", "worker.js", "online.js", "sw.js", "licences.txt"):
        shutil.copy(ROOT / "online" / f, out)
    page = (ROOT / "web/index.html").read_text(encoding="utf-8")
    old = '<script type="module" src="app.js"></script>'
    assert page.count(old) == 1
    page = page.replace(old, FOOT + PAGE).replace("<title>", '<meta name="description" content="Read a Cantonese sentence aloud and see which syllables came out wrong. A prototype that runs in your browser.">\n<title>')
    (out / "index.html").write_text(page, encoding="utf-8")
    for d in ("data", "model", "ort"):
        (out / d).mkdir()
    for f in ("sentences.json", "readings.txt"):
        shutil.copy(ROOT / "data" / f, out / "data")
    shutil.copy(ROOT / "models/char-ctc-4bit/vocab.json", out / "data")
    for f in ("selftest.bin", "selftest.json"):
        shutil.copy(ROOT / "online" / f, out / "data")
    (out / "data/evaluation.json").write_text(json.dumps(evaluation(results), ensure_ascii=False), encoding="utf-8")
    for f in ("ort.webgpu.min.mjs", "ort-wasm-simd-threaded.asyncify.mjs", "ort-wasm-simd-threaded.asyncify.wasm", "ort.wasm.min.mjs", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"):
        shutil.copy(ort / f, out / "ort")
    blob, parts = model.read_bytes(), []
    for i in range(0, len(blob), PIECE):
        piece, name = blob[i:i + PIECE], f"model/{hashlib.sha256(blob).hexdigest()[:8]}-{i // PIECE:02d}.bin"
        (out / name).write_bytes(piece)
        parts.append({"file": name, "bytes": len(piece), "sha256": hashlib.sha256(piece).hexdigest()})
    (out / "model/model.json").write_text(json.dumps({"bytes": len(blob), "parts": parts}), encoding="utf-8")
    (out / ".nojekyll").touch()
    print(f"{len(parts)} model pieces, {sum(f.stat().st_size for f in out.rglob('*') if f.is_file()) / 1e6:.0f} MB in all")


if __name__ == "__main__":
    main(*(Path(a).resolve() for a in sys.argv[1:5]))
