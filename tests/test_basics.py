"""Quick checks that need no speech model.   .venv/bin/python -m unittest tests.test_basics"""
import json
import unittest

import numpy as np

from spein import checker, pitch, scoring
from spein.engine import align
from spein.jyutping import guess, han, readings, split, valid


class Basics(unittest.TestCase):
    def test_split(self):
        self.assertEqual(split("gwong2"), ("gw", "ong", 2))
        self.assertEqual(split("ngo5"), ("ng", "o", 5))
        self.assertEqual(split("m4"), ("", "m", 4))
        self.assertEqual(split("ng5"), ("", "ng", 5))
        self.assertEqual(split("uk1"), ("", "uk", 1))

    def test_tables_are_valid(self):
        self.assertFalse([s for v in readings().values() for s in v if not valid(s)])
        for s in json.loads((checker.ROOT / "data/sentences.json").read_text(encoding="utf-8")):
            pairs = checker.parse(s["text"], s["jyutping"])
            for ch, alts in pairs:
                self.assertTrue(set(alts) & set(readings()[ch]), f"{ch} {alts} not in the reading table")

    def test_alignment_keeps_order(self):
        emit = np.full((12, 3), 1e-4)
        emit[2, 0] = emit[6, 1] = emit[9, 2] = 0.9
        gap = 1 - emit.sum(1)
        self.assertEqual([a for a, _ in align(gap, emit)], [2, 6, 9])

    def test_marks(self):
        ev = {"syllable": "tin1", "exact": .01, "start": .97, "ending": .99, "tone": .01, "strength": 1, "heard": [("tin4", .96), ("tin1", .01)]}
        m = scoring.mark(ev)
        self.assertEqual((m["status"], m["wrong_part"], m["heard"]), ("wrong", ["tone"], "tin4"))
        self.assertTrue(scoring.lazy(split("nei5"), split("lei5")))
        self.assertTrue(scoring.lazy(split("hang4"), split("han4")))
        self.assertFalse(scoring.lazy(split("tin1"), split("tin4")))

    def test_pitch(self):
        t = np.arange(16000) / 16000
        for hz in (110, 220, 380):
            tone = sum(np.sin(2 * np.pi * hz * k * t) / k for k in range(1, 6)).astype(np.float32)
            self.assertAlmostEqual(float(np.nanmedian(pitch.track(tone))), hz, delta=hz * .03)

    def test_bad_input(self):
        for text, jp in (("", "gam1"), ("今日", "gam1"), ("今日", "gam1 jat9"), ("今日", "gam1 ?")):
            with self.assertRaises(ValueError):
                checker.parse(text, jp)
        self.assertEqual(han("今日，好！"), ["今", "日", "好"])
        self.assertEqual(guess("今日")[0], "gam1")


if __name__ == "__main__":
    unittest.main()
