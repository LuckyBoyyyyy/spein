"""Measures Spein on audio where the right answer is known, and writes data/evaluation.json for the results page.

  .venv/bin/python -m tests.evaluate

1. Sample: the Mac's Cantonese voice reading every sentence correctly       -> any flag is a false alarm
2. Sample: the same voice with one syllable swapped for a wrong one         -> that syllable should be flagged
3. Public human clips (FLEURS), read by volunteers, taken to be correct     -> any flag is a false alarm
"""
import json
import subprocess
import tempfile
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path

from spein import checker
from spein.jyutping import han

DATA = checker.ROOT / "data"


def speak(job):
    path, text = job
    subprocess.run(["say", "-v", "Sinji", "-r", "150", "-o", str(path), text], check=True)


def main():
    sentences = {s["id"]: s for s in json.loads((DATA / "sentences.json").read_text(encoding="utf-8"))}
    planted = json.loads((DATA / "planted_errors.json").read_text(encoding="utf-8"))["items"]
    public = json.loads((DATA / "public_clips.json").read_text(encoding="utf-8"))["clips"]
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        jobs = [(tmp / f"{k}.aiff", s["text"]) for k, s in sentences.items()]
        jobs += [(tmp / f"p{i}.aiff", sentences[k]["text"].replace(a, b)) for i, (k, a, b, _, _) in enumerate(planted)]
        with ThreadPoolExecutor(3) as pool:
            list(pool.map(speak, jobs))

        run = lambda path, s, src: checker.check(path, s["text"], s["jyutping"], src, save=False)
        clean = {k: run(tmp / f"{k}.aiff", s, "sample") for k, s in sentences.items()}
        swapped = [run(tmp / f"p{i}.aiff", sentences[p[0]], "sample") for i, p in enumerate(planted)]
    human = {c["id"]: run(DATA / "public_clips" / f"{c['id']}.wav", c, "public") for c in public}

    rows, by_kind = [], {}
    for (sid, char, said_char, said, kind), r in zip(planted, swapped):
        s = r["syllables"][han(sentences[sid]["text"]).index(char)]
        part = {"start": "start", "ending": "ending", "tone": "tone"}[kind]
        row = {"sentence": sentences[sid]["text"], "char": char, "expected": s["expected"], "said": said, "said_char": said_char, "kind": kind,
               "status": s["status"], "heard": s["heard"], "caught": s["status"] != "good", "part_named": bool(s["wrong_part"]) and part in s["wrong_part"]}
        rows.append(row)
        k = by_kind.setdefault(kind, {"n": 0, "caught": 0, "part_named": 0})
        k["n"] += 1; k["caught"] += row["caught"]; k["part_named"] += row["part_named"]

    def alarms(results):
        flat = [s for r in results for s in r["syllables"]]
        c = Counter(s["status"] for s in flat)
        return {"clips": len(results), "syllables": len(flat), "flagged": len(flat) - c["good"], **{k: c[k] for k in ("good", "unsure", "wrong", "missing")},
                "flags": [{"char": s["char"], "expected": s["expected"], "heard": s["heard"], "status": s["status"]} for s in flat if s["status"] != "good"]}

    out = {"time": datetime.now().astimezone().isoformat(timespec="seconds"), "model": checker.MODEL,
           "planted": {"n": len(rows), "caught": sum(r["caught"] for r in rows), "part_named": sum(r["part_named"] for r in rows), "by_kind": by_kind, "rows": rows},
           "clean": alarms(list(clean.values())), "human": alarms(list(human.values())),
           "clean_scores": {k: r["summary"]["score"] for k, r in clean.items()}}
    (DATA / "evaluation.json").write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    checker.log({"event": "evaluation", "planted_caught": f"{out['planted']['caught']}/{len(rows)}",
                 "false_alarms_sample_voice": f"{out['clean']['flagged']}/{out['clean']['syllables']}",
                 "false_alarms_public_humans": f"{out['human']['flagged']}/{out['human']['syllables']}"})
    return out


if __name__ == "__main__":
    o = main()
    p = o["planted"]
    print(f"planted errors caught {p['caught']}/{p['n']}, right part named {p['part_named']}/{p['n']}", p["by_kind"])
    for r in p["rows"]:
        if not r["caught"] or not r["part_named"]:
            print("  ", r["char"], r["expected"], "said", r["said"], "->", r["status"], r["heard"])
    for k in ("clean", "human"):
        print(k, "false alarms", o[k]["flagged"], "/", o[k]["syllables"], [(f["char"], f["expected"], f["heard"], f["status"]) for f in o[k]["flags"]])
    print(o["clean_scores"])
