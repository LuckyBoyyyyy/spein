"""Downloads the small speech model (about 200 MB) from Spein's website, once.   .venv/bin/python -m spein.get_model"""
import hashlib
import json
import sys
import urllib.request
from pathlib import Path

SITE = "https://luckyboyyyyy.github.io/spein/"
FOLDER = Path(__file__).resolve().parent.parent / "models" / "char-ctc-4bit"


def get(path: str) -> bytes:
    with urllib.request.urlopen(SITE + path, timeout=60) as r:
        return r.read()


def main():
    if (FOLDER / "model.onnx").exists():
        return print("The speech model is already here.")
    FOLDER.mkdir(parents=True, exist_ok=True)
    info, unfinished = json.loads(get("model/model.json")), FOLDER / "model.part"
    with open(unfinished, "wb") as out:
        for i, part in enumerate(info["parts"], 1):
            data = get(part["file"])
            if len(data) != part["bytes"] or hashlib.sha256(data).hexdigest() != part["sha256"]:
                sys.exit("The download was damaged. Run this again.")
            out.write(data)
            print(f"\rDownloading the speech model: {out.tell() // 1_000_000} of {info['bytes'] // 1_000_000} MB", end="", flush=True)
    print()
    (FOLDER / "vocab.json").write_bytes(get("data/vocab.json"))
    unfinished.rename(FOLDER / "model.onnx")


if __name__ == "__main__":
    main()
