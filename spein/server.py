"""Local web server. Only reachable from this computer."""
import json
import tempfile
import threading
import traceback
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.middleware.trustedhost import TrustedHostMiddleware

from . import checker
from .jyutping import guess, han

ROOT = checker.ROOT
app = FastAPI(title="Spein", docs_url=None, redoc_url=None)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])
state = {"ready": False, "error": None}


def warm_up():
    try:
        checker.recogniser()
        state["ready"] = True
    except Exception as e:
        state["error"] = str(e)
        traceback.print_exc()


threading.Thread(target=warm_up, daemon=True).start()


@app.get("/api/status")
def status():
    return state


@app.get("/api/sentences")
def sentences():
    return json.loads((ROOT / "data" / "sentences.json").read_text(encoding="utf-8"))


@app.get("/api/guess")
def guess_readings(text: str):
    return {"chars": han(text), "jyutping": guess(text)}


@app.post("/api/check")
def check(audio: UploadFile = File(...), text: str = Form(...), jyutping: str = Form(...), source: str = Form("mic")):
    if source not in ("mic", "file"):
        raise HTTPException(400, "Unknown source.")
    data = audio.file.read(20_000_001)
    if len(data) > 20_000_000:
        raise HTTPException(413, "That file is over 20 MB.")
    with tempfile.NamedTemporaryFile(suffix=".audio") as tmp:
        tmp.write(data)
        tmp.flush()
        try:
            return checker.check(tmp.name, text, jyutping, source)
        except ValueError as e:
            checker.log({"event": "rejected", "source": source, "text": text, "reason": str(e)})
            raise HTTPException(422, str(e))
        except checker.engine.subprocess.CalledProcessError:
            checker.log({"event": "rejected", "source": source, "text": text, "reason": "not readable as audio"})
            raise HTTPException(422, "Spein could not read that file as audio.")


@app.get("/api/runs")
def runs():
    keep = ("id", "time", "source", "note", "text", "seconds", "summary", "total_ms")
    return [{k: e[k] for k in keep} | {"source_label": checker.SOURCES[e["source"]]} for e in checker.log_entries(500)
            if e["event"] == "check" and (checker.RUNS / e["id"]).exists()]


@app.get("/api/runs/{run_id}")
def run(run_id: str):
    r = checker.load_run(run_id)
    if not r:
        raise HTTPException(404, "No such run.")
    return r


@app.get("/api/runs/{run_id}/audio")
def run_audio(run_id: str):
    if not checker.load_run(run_id):
        raise HTTPException(404, "No such run.")
    return FileResponse(checker.RUNS / run_id / "audio.wav", media_type="audio/wav")


@app.get("/api/log")
def log():
    return checker.log_entries()


@app.get("/api/evaluation")
def evaluation():
    path = ROOT / "data" / "evaluation.json"
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else JSONResponse(None)


app.mount("/", StaticFiles(directory=ROOT / "web", html=True), name="web")
