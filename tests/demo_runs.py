"""Fills Past runs with real checks of real audio files.   .venv/bin/python -m tests.demo_runs [your_recording]

Computer-voice runs are tagged "Sample" in the app. If you give a recording of 今日天氣好好，我哋去公園玩。 it is checked too.
"""
import json
import subprocess
import sys
import tempfile
from pathlib import Path

from spein import checker

DATA = checker.ROOT / "data"
S = {s["id"]: s for s in json.loads((DATA / "sentences.json").read_text(encoding="utf-8"))}
HUMAN = {c["id"]: c for c in json.loads((DATA / "public_clips.json").read_text(encoding="utf-8"))["clips"]}
SPOKEN = [  # sentence, swaps, note
    ("water", {}, "Read correctly by the Mac's Cantonese voice."),
    ("park", {"天": "田", "去": "許"}, "Two mistakes planted: tin1 said as tin4, heoi3 said as heoi2."),
    ("count", {"三": "山", "七": "不"}, "Two mistakes planted: saam1 said as saan1, cat1 said as bat1."),
    ("apple", {"果": "過"}, "One mistake planted: gwo2 said as gwo3."),
]

if __name__ == "__main__":
    for cid in ("1570", "1598"):
        r = checker.check(DATA / "public_clips" / f"{cid}.wav", HUMAN[cid]["text"], HUMAN[cid]["jyutping"], "public", "Volunteer reading, CC BY 4.0.")
        print(r["text"], r["summary"])
    with tempfile.TemporaryDirectory() as tmp:
        for sid, swaps, note in SPOKEN:
            text = S[sid]["text"]
            for a, b in swaps.items():
                text = text.replace(a, b)
            out = Path(tmp) / f"{sid}.aiff"
            subprocess.run(["say", "-v", "Sinji", "-r", "150", "-o", str(out), text], check=True)
            r = checker.check(out, S[sid]["text"], S[sid]["jyutping"], "sample", note)
            print(r["text"], r["summary"], [(s["char"], s["expected"], s["heard"]) for s in r["syllables"] if s["status"] != "good"])
    if len(sys.argv) > 1:
        r = checker.check(sys.argv[1], S["park"]["text"], S["park"]["jyutping"], "file", "Voice note.")
        print(r["text"], r["summary"], [(s["char"], s["expected"], s["heard"], s["status"]) for s in r["syllables"] if s["status"] != "good"])
