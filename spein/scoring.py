"""Turns the evidence from engine.py into marks a learner can read.

Thresholds were chosen by looking at real runs (see tests/evaluate.py), not taken from research.
"""
from .jyutping import TONES, split

GOOD, WRONG = 0.50, 0.20   # how much of the model's belief must sit on the expected syllable
QUIET = 0.30               # below this the model mostly heard a gap


def explain_onset(o): return f"“{o}”" if o else "no consonant"


def lazy(exp, got):
    """Well-known everyday sound changes (懶音), so a mark can say 'common habit' and not just 'wrong'."""
    (o1, f1, _), (o2, f2, _) = exp, got
    if f1 == f2 and (o1, o2) in {("n", "l"), ("ng", ""), ("", "ng"), ("gw", "g"), ("kw", "k")}:
        return True
    return o1 == o2 and f1[:-2] == f2[:-1] and f1.endswith("ng") and f2.endswith("n") or \
        (o1 == o2 and f1[:-1] == f2[:-1] and f1.endswith("k") and f2.endswith("t"))


def mark(ev: dict) -> dict:
    exp = split(ev["syllable"])
    heard = next((h for h, _ in ev["heard"] if h != ev["syllable"]), None)
    score = round(100 * (0.5 * ev["exact"] + (ev["start"] + ev["ending"] + ev["tone"]) / 6))
    if ev["strength"] < QUIET:
        return {"status": "missing", "score": min(score, 20), "heard": None, "wrong_part": None, "habit": False,
                "tip": "Spein could not hear this syllable. It may be missing or too quiet."}
    if ev["exact"] >= GOOD:
        return {"status": "good", "score": score, "heard": ev["syllable"], "wrong_part": None, "habit": False,
                "tip": "Matches the expected sound."}
    status = "wrong" if ev["exact"] < WRONG else "unsure"
    got = split(heard)
    parts = [n for n, a, b in zip(("start", "ending", "tone"), exp, got) if a != b]
    tips = []
    if "start" in parts:
        tips.append(f"Starts with {explain_onset(exp[0])}, Spein heard {explain_onset(got[0])}.")
    if "ending" in parts:
        tips.append(f"Ends with “{exp[1]}”, Spein heard “{got[1]}”.")
    if "tone" in parts:
        tips.append(f"Tone {exp[2]} ({TONES[exp[2]][0]}), Spein heard tone {got[2]} ({TONES[got[2]][0]}).")
    habit = lazy(exp, got)
    if habit:
        tips.append("Many native speakers do this too (懶音).")
    return {"status": status, "score": score, "heard": heard, "wrong_part": parts, "habit": habit, "tip": " ".join(tips)}


def sentence(marks: list) -> dict:
    n = len(marks)
    counts = {k: sum(m["status"] == k for m in marks) for k in ("good", "unsure", "wrong", "missing")}
    score = round(sum(m["score"] for m in marks) / n)
    return {"score": score, "syllables": n, **counts, "off_script": counts["good"] < 0.35 * n}
