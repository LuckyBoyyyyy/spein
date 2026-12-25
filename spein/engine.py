"""The checking mechanism.

1. A speech model turns the audio into, for every 20 ms frame, a probability for each symbol it knows.
2. Those are folded into probabilities per Jyutping syllable.
3. The expected sentence is lined up against the frames (Viterbi over a CTC graph), so each syllable
   gets its own stretch of audio, even when it was said wrongly.
4. Inside that stretch Spein asks how much evidence there is for the expected start sound, ending and tone,
   compared with everything else the model thinks it could have been.
"""
import json
import subprocess
import threading
import unicodedata
from pathlib import Path

import numpy as np

from .jyutping import readings, split, valid

ROOT = Path(__file__).resolve().parent.parent
MODELS = ROOT / "models"
SR = 16000
FRAME = 0.02  # seconds per model frame


def load_audio(path) -> np.ndarray:
    """Any audio file -> 16 kHz mono float32, through ffmpeg."""
    raw = subprocess.run(["ffmpeg", "-v", "error", "-nostdin", "-i", str(path), "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, dtype=np.float32).copy()


class Recogniser:
    """A CTC speech model whose output is folded into Jyutping syllable probabilities."""

    def __init__(self, folder: str):
        import onnxruntime
        self.name = folder
        self.model = onnxruntime.InferenceSession(MODELS / folder / "model.onnx", providers=["CPUExecutionProvider"])
        self.lock = threading.Lock()
        vocab = json.loads((MODELS / folder / "vocab.json").read_text(encoding="utf-8"))
        self.blank = [vocab["[PAD]"]] + ([vocab["|"]] if "|" in vocab else [])  # "|" is only a word gap
        self.symbols = {i: k for k, i in vocab.items()}
        table = readings()
        self.reads = {}  # symbol id -> its possible syllables
        for sym, i in vocab.items():
            r = (sym,) if valid(sym) else table.get(unicodedata.normalize("NFKC", sym), ())
            if r:
                self.reads[i] = r
        self.known = np.array(sorted(self.reads))
        self._masks = {}

    def frames(self, audio: np.ndarray):
        """-> gap probability [T], and probability of every symbol [T, V], one row per 20 ms"""
        x = (audio - audio.mean()) / (audio.std() + 1e-7)
        with self.lock:
            z = self.model.run(None, {"audio": x.astype(np.float32)[None]})[0][0].astype(np.float64)
        p = np.exp(z - z.max(1, keepdims=True))
        p /= p.sum(1, keepdims=True)
        return p[:, self.blank].sum(1), p

    def transcript(self, p: np.ndarray) -> str:
        ids = p.argmax(1)
        return "".join(self.symbols[int(i)] for t, i in enumerate(ids)
                       if i not in self.blank and (t == 0 or ids[t - 1] != i)).replace("[UNK]", "")

    def masks(self, syl: str) -> dict:
        """For an expected syllable: which symbols share its whole sound, start, ending or tone.
        A symbol with several readings counts as a match if any one of them matches."""
        if syl not in self._masks:
            on, fi, to = split(syl)
            m = {k: np.zeros(len(self.symbols), dtype=np.float32) for k in ("exact", "start", "ending", "tone", "near")}
            for i, reads in self.reads.items():
                for r in reads:
                    o, f, t = split(r)
                    m["exact"][i] = max(m["exact"][i], r == syl)
                    m["start"][i] = max(m["start"][i], o == on)
                    m["ending"][i] = max(m["ending"][i], f == fi)
                    m["tone"][i] = max(m["tone"][i], t == to)
                    m["near"][i] = max(m["near"][i], (1 if o == on else .12) * (1 if f == fi else .12) * (1 if t == to else .4))
            self._masks[syl] = m
        return self._masks[syl]

    def nearest_reading(self, symbol: int, syl: str) -> str:
        on, fi, to = split(syl)
        return max(self.reads[symbol], key=lambda r: (r == syl) * 4 + sum(a == b for a, b in zip(split(r), (on, fi, to))))


def align(blank: np.ndarray, emit: np.ndarray):
    """Viterbi over blank, s1, blank, s2, ... -> the frame range each syllable occupies."""
    T, N = emit.shape
    S = 2 * N + 1
    lp = np.empty((T, S))
    lp[:, 0::2] = np.log(blank + 1e-8)[:, None]
    lp[:, 1::2] = np.log(emit + 1e-8)
    score = np.full(S, -np.inf)
    score[:2] = lp[0, :2]
    back = np.zeros((T, S), dtype=np.int8)
    for t in range(1, T):
        one = np.concatenate(([-np.inf], score[:-1]))
        two = np.concatenate(([-np.inf, -np.inf], score[:-2]))
        two[0::2] = -np.inf  # a blank between two syllables cannot be skipped into
        opts = np.stack([score, one, two])
        back[t] = opts.argmax(0)
        score = opts.max(0) + lp[t]
    s = S - 1 if score[S - 1] >= score[S - 2] else S - 2
    path = [s]
    for t in range(T - 1, 0, -1):
        s -= back[t, s]
        path.append(s)
    path = np.array(path[::-1])
    return [(int(np.where(path == 2 * i + 1)[0][0]), int(np.where(path == 2 * i + 1)[0][-1]) + 1) for i in range(N)]


def syllable_evidence(rec: Recogniser, p: np.ndarray, a: int, b: int, syl: str) -> dict:
    """What the model believed during frames a..b, compared with one expected syllable."""
    mass = p[a:b].sum(0)
    total = float(mass[rec.known].sum()) + 1e-9
    m = rec.masks(syl)
    out = {k: float((mass * m[k]).sum() / total) for k in ("exact", "start", "ending", "tone")}
    out["strength"] = float((1 - p[a:b][:, rec.blank].sum(1)).max())
    heard = {}
    for i in rec.known[np.argsort(-mass[rec.known])[:12]]:
        r = rec.nearest_reading(int(i), syl)
        heard[r] = heard.get(r, 0) + float(mass[i] / total)
    out["heard"] = sorted(((r, round(v, 3)) for r, v in heard.items()), key=lambda x: -x[1])[:4]
    out["syllable"] = syl
    return out


def listen(rec: Recogniser, audio: np.ndarray, expected: list) -> dict:
    """expected: one entry per character, each a list of accepted syllables, e.g. [["gam1"], ["jyun2", "jyun4"]]"""
    gap, p = rec.frames(audio)
    if len(p) < 2 * len(expected):
        raise ValueError("The recording is too short for this sentence.")
    near = np.stack([p @ np.max([rec.masks(s)["near"] for s in alts], 0) for alts in expected], 1)
    spans = align(gap, near)
    found = []
    for alts, (a, b) in zip(expected, spans):
        best = max((syllable_evidence(rec, p, a, b, s) for s in alts), key=lambda e: round(e["exact"], 2))  # near ties go to the first listed
        found.append({**best, "frames": (a, b)})
    return {"found": found, "transcript": rec.transcript(p), "frames": len(p)}
