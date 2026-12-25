# Spein

Spein checks Cantonese pronunciation. Someone reads a sentence aloud, and Spein marks each syllable the way a teacher marks a practice book: ticks for the right ones, red circles for the wrong ones, and a note on whether the start, the ending or the tone was off.

It is a prototype. It runs entirely on this Mac: no account, no API key, and no recording leaves the computer.

## Start it

Double-click **Start Spein.command**. The page opens at http://localhost:8110 after a few seconds. Keep the Terminal window open while you use it; closing it stops Spein.

- If macOS asks whether Terminal or Python may open your Documents folder, allow it. Spein lives in that folder.
- The first time you press Record, allow the microphone in the browser.

## A two-minute demo

1. **Practise**: read the first sentence normally and stop.
2. Read it again with one tone wrong on purpose, for example 天 (tin1) said low like 田 (tin4). Click the circled square to see what Spein heard and the pitch drawing.
3. **Past runs**: open the "Sample" runs, which have mistakes planted at known places.
4. **How accurate is it?**: the measured results, including what it missed.

Good sentences for planted mistakes are 今日天氣好好 and 一二三四五六七八九十.

## How the checking works

1. ffmpeg turns the recording into 16 kHz sound.
2. A Cantonese speech model gives, for every 20 ms, a probability for each of about 3,500 characters. Spein groups those by sound, using its own character-to-Jyutping table.
3. The expected sentence is lined up with the recording. A wrong syllable can still be placed, because syllables that sound partly alike count partly.
4. For each syllable, Spein measures how much of the model's belief sits on the expected sound: 50% or more is right, under 20% is wrong, and between the two is "unsure".
5. A syllable's score is half "whole syllable matched" and half "start, ending and tone matched", so getting two of three parts right earns some marks. The sentence score is the average.

The pitch drawing is worked out separately from the sound itself. It is there to help the learner and does not change the mark.

## What was measured

Full details are on the "How accurate is it?" page and in `data/evaluation.json`.

| Test | Result |
|---|---|
| Sample: computer voice with one planted mistake per sentence | 32 of 37 caught |
| Sample: computer voice reading correctly | 4 of 91 syllables marked by mistake |
| Public recordings of adults reading formal Chinese | 45 of 234 syllables marked by mistake |

Limits worth saying out loud:

- It has **not** been tested on children or on non-native speakers, the people it is for.
- The 50% and 20% limits were chosen by looking at the same clips used in this test, and one practice sentence was replaced after the model kept misreading it. Results on new speech will probably be worse.
- The speech model was trained to write down words, so it can "correct" a small mistake into the word it expects.
- Extra words are not marked. The reading table was written by hand and not checked against a dictionary.

## What is real and what is sample

- Every result and log line was written by the program during a real run. `runs/log.jsonl` is the raw log.
- Runs tagged **Sample: computer voice** were spoken by the Mac's built-in voice, not a person.
- "Uploaded recording" and "Live microphone" runs are real people. "Public human clip" runs are volunteers from the FLEURS dataset.

## Borrowed work

| What | From | Licence |
|---|---|---|
| Speech model, unchanged except for file format (`models/char-ctc`) | [ctl/wav2vec2-large-xlsr-cantonese](https://huggingface.co/ctl/wav2vec2-large-xlsr-cantonese), built on Meta's wav2vec2-large-xlsr-53 and trained on Mozilla Common Voice | Apache 2.0 |
| 12 human clips and their sentences (`data/public_clips`) | [Google FLEURS](https://huggingface.co/datasets/google/fleurs), Cantonese | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| Libraries | PyTorch, Hugging Face Transformers, NumPy, SoundFile, FastAPI, Uvicorn, ffmpeg | Open source, see each project |
| Sample voice | Sinji, built into macOS | Apple |

The checking, scoring, pitch tracking, web pages, practice sentences and reading table were written for this project, with no code copied from elsewhere. They use well-known methods: CTC alignment, "goodness of pronunciation" scoring and autocorrelation pitch tracking. **They were written by Claude, an AI coding assistant, at the project owner's direction.**

## Files

- `spein/`: engine (`engine.py`), marks (`scoring.py`), pitch (`pitch.py`), one full check (`checker.py`), web server (`server.py`)
- `web/`: the pages
- `data/`: sentences, reading table, planted mistakes, public clips, measured results
- `runs/`: every check, with its audio. Delete a run's folder to remove that recording. It is private and is not on GitHub, so a fresh copy starts with no past runs
- `tests/`: `python -m tests.evaluate` repeats the measurement, `python -m unittest tests.test_basics` runs the quick checks

## Set it up on another Mac

The speech model (1.2 GB) is too big for GitHub, so it is downloaded once from Hugging Face. No account is needed. You need Python 3.12 and [Homebrew](https://brew.sh). In Terminal, inside this folder:

```bash
brew install ffmpeg
python3.12 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/hf download ctl/wav2vec2-large-xlsr-cantonese config.json preprocessor_config.json special_tokens_map.json tokenizer_config.json vocab.json pytorch_model.bin --local-dir models/char-ctc
```

Then double-click **Start Spein.command**. To fill **Past runs** with the public clips and the computer-voice samples, run `.venv/bin/python -m tests.demo_runs`. The samples need the Mac's Cantonese voice, Sinji.
