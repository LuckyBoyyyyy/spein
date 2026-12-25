"""Jyutping helpers: split a syllable into start sound, ending and tone, and look up characters."""
import re
import unicodedata
from functools import lru_cache
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ONSETS = ["ng", "gw", "kw", "b", "p", "m", "f", "d", "t", "n", "l", "g", "k", "h", "w", "z", "c", "s", "j"]
SYLLABLE = re.compile(r"^[a-z]+[1-6]$")

# Tone name and Chao pitch numbers (1 = low, 5 = high)
TONES = {1: ("high level", "55"), 2: ("high rising", "25"), 3: ("mid level", "33"),
         4: ("low falling", "21"), 5: ("low rising", "23"), 6: ("low level", "22")}


@lru_cache(maxsize=None)
def split(syl: str):
    """'gwong2' -> ('gw', 'ong', 2); 'm4' -> ('', 'm', 4)"""
    base, tone = syl[:-1], int(syl[-1])
    if base in ("m", "ng"):
        return "", base, tone
    for on in ONSETS:
        if base.startswith(on) and len(base) > len(on):
            return on, base[len(on):], tone
    return "", base, tone


def valid(syl: str) -> bool:
    if not SYLLABLE.match(syl):
        return False
    _, final, _ = split(syl)
    return final in ("m", "ng") or bool(re.match(r"^(aa|a|e|i|oe|eo|o|u|yu)(i|u|m|n|ng|p|t|k)?$", final))


@lru_cache(maxsize=1)
def readings() -> dict:
    """character -> tuple of Jyutping readings, from the hand-written table in data/readings.txt"""
    out: dict = {}
    for line in (ROOT / "data" / "readings.txt").read_text(encoding="utf-8").splitlines():
        parts = line.strip().split(None, 1)
        if len(parts) == 2 and not line.startswith("#"):
            for ch in parts[1]:
                out.setdefault(ch, [])
                if parts[0] not in out[ch]:
                    out[ch].append(parts[0])
    return {k: tuple(v) for k, v in out.items()}


def han(text: str) -> list:
    """The Chinese characters in a sentence, without punctuation."""
    return [c for c in unicodedata.normalize("NFKC", text) if "\u3400" <= c <= "\u9fff"]


def guess(text: str) -> list:
    """First listed reading for each character; None when the table does not have it."""
    table = readings()
    return [table[c][0] if c in table else None for c in han(text)]
