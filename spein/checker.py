"""One check, start to finish, with every step timed and logged to runs/."""
import json
import re
import secrets
import threading
import time
from datetime import datetime
from pathlib import Path

import numpy as np
import soundfile as sf

from . import engine, pitch, scoring
from .jyutping import TONES, han, valid

ROOT = Path(__file__).resolve().parent.parent
RUNS = ROOT / "runs"
MODEL = "char-ctc-4bit"
MAX_SECONDS = 20
SOURCES = {"mic": "Live microphone", "file": "Uploaded recording", "sample": "Sample: computer voice", "public": "Public human clip (FLEURS)"}
_rec, _load_lock, _write_lock = None, threading.Lock(), threading.Lock()


def recogniser():
    global _rec
    with _load_lock:
        if _rec is None:
            _rec = engine.Recogniser(MODEL)
    return _rec


def parse(text: str, jyutping: str) -> list:
    chars, sylls = han(text), jyutping.lower().split()
    if not chars:
        raise ValueError("The sentence has no Chinese characters.")
    if len(chars) != len(sylls):
        raise ValueError(f"{len(chars)} characters but {len(sylls)} syllables of Jyutping. They must match one to one.")
    out = [s.split("/") for s in sylls]
    bad = [s for alts in out for s in alts if not valid(s)]
    if bad:
        raise ValueError(f"Not a Jyutping syllable: {bad[0]}. Each needs letters and a tone number, like jyut6.")
    return list(zip(chars, out))


def check(audio_path, text: str, jyutping: str, source: str, note: str = "", save: bool = True) -> dict:
    steps, t0 = [], time.perf_counter()

    def step(name, detail):
        nonlocal t0
        now = time.perf_counter()
        steps.append({"step": name, "ms": round((now - t0) * 1000), "detail": detail})
        t0 = now

    expected = parse(text, jyutping)
    audio = engine.load_audio(audio_path)
    seconds = len(audio) / engine.SR
    if seconds < 0.4:
        raise ValueError("The recording is too short.")
    if seconds > MAX_SECONDS:
        raise ValueError(f"The recording is {seconds:.0f} s long. Keep it under {MAX_SECONDS} s.")
    peak = float(np.abs(audio).max())
    if peak < 0.004:
        raise ValueError("The recording is silent. Check that the right microphone is on.")
    step("Decode audio", f"{seconds:.2f} s, peak level {peak:.2f}")
    rec = recogniser()
    step("Load speech model", f"{MODEL}, {len(rec.known)} characters with a known reading")
    res = engine.listen(rec, audio, [alts for _, alts in expected])
    step("Listen and line up", f"{res['frames']} frames, heard: {res['transcript'] or 'nothing'}")
    semis = pitch.semitones(pitch.track(audio))
    step("Track pitch", f"{int((~np.isnan(semis)).sum())} of {len(semis)} frames voiced")

    # Measured on real clips: the model marks a syllable about 0.05 s before the middle of its vowel,
    # and the quiet gap between syllables falls about 0.05 s before the mark.
    marks_at = [f["frames"][0] * engine.FRAME for f in res["found"]]
    syllables = []
    for i, ((char, alts), f) in enumerate(zip(expected, res["found"])):
        start = max(0, marks_at[i] - 0.05)
        end = min(marks_at[i + 1] - 0.05 if i + 1 < len(marks_at) else seconds, start + 0.45)
        curve = pitch.tidy(semis[int(start * 100):int(end * 100)])
        syllables.append({"char": char, "expected": f["syllable"], "accepted": alts, **scoring.mark(f),
                          "start": round(start, 2), "end": round(end, 2),
                          "belief": {k: round(f[k], 3) for k in ("exact", "start", "ending", "tone", "strength")} | {"heard": f["heard"]},
                          "tone": {"number": int(f["syllable"][-1]), "name": TONES[int(f["syllable"][-1])][0], "chao": TONES[int(f["syllable"][-1])][1]},
                          "pitch": [None if np.isnan(v) else round(float(v), 1) for v in curve]})
    summary = scoring.sentence(syllables)
    step("Score", f"{summary['good']} of {summary['syllables']} good, score {summary['score']}")

    now = datetime.now().astimezone()
    result = {"id": now.strftime("%Y%m%d-%H%M%S-") + secrets.token_hex(2), "time": now.isoformat(timespec="seconds"),
              "source": source, "source_label": SOURCES[source], "note": note, "text": text, "transcript": res["transcript"],
              "seconds": round(seconds, 2), "summary": summary, "syllables": syllables, "steps": steps, "model": MODEL,
              "pitch_range": pitch.speaking_range(semis), "total_ms": sum(s["ms"] for s in steps)}
    if save:
        folder = RUNS / result["id"]
        folder.mkdir(parents=True)
        sf.write(folder / "audio.wav", audio, engine.SR)
        (folder / "result.json").write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding="utf-8")
        log({"event": "check", **{k: result[k] for k in ("id", "time", "source", "note", "text", "transcript", "seconds", "summary", "steps", "model", "total_ms")}})
    return result


def log(entry: dict):
    RUNS.mkdir(exist_ok=True)
    with _write_lock, open(RUNS / "log.jsonl", "a", encoding="utf-8") as f:
        f.write(json.dumps({"logged": datetime.now().astimezone().isoformat(timespec="seconds"), **entry}, ensure_ascii=False) + "\n")


def log_entries(limit: int = 200) -> list:
    path = RUNS / "log.jsonl"
    if not path.exists():
        return []
    return [json.loads(l) for l in path.read_text(encoding="utf-8").splitlines() if l.strip()][-limit:][::-1]


def load_run(run_id: str):
    if not re.fullmatch(r"\d{8}-\d{6}-[0-9a-f]{4}", run_id):
        return None
    path = RUNS / run_id / "result.json"
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None
