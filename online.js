// Stands in for spein/server.py when Spein is opened from a link: same answers, but worked out inside this browser.
// Nothing is uploaded. Results live in memory and are gone when the page is closed or reloaded.
import { SR, parseReadings, han } from "./engine.js";
const SOURCES = { mic: "Live microphone", file: "Uploaded recording" }, MODEL = "char-ctc, 4-bit, in the browser";
const runs = [], entries = [], sounds = new Map(), waiting = new Map(), watchers = new Set();
let worker, count = 0, table, state = { stage: "idle" }, loading;
const set = s => { state = s; watchers.forEach(f => f(state)); };
export const isReady = () => state.stage === "ready";
export const audioUrl = id => sounds.get(id) ?? "";
const json = async p => { const r = await fetch(p); if (!r.ok) throw new Error(`Could not load ${p} (error ${r.status}).`); return r.json(); };

function ask(job, extra = {}, transfer = []) {
  if (!worker) {
    worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }) => {
      if (data.type === "stage") return set(data);
      const w = waiting.get(data.id); waiting.delete(data.id);
      data.type === "done" ? w.ok(data.value) : w.no(new Error(data.message));
    };
    worker.onerror = () => { waiting.forEach(w => w.no(new Error("The speech model could not start in this browser. Try the latest Chrome or Safari."))); waiting.clear(); worker.terminate(); worker = null; };
  }
  return new Promise((ok, no) => { const id = ++count; waiting.set(id, { ok, no }); worker.postMessage({ id, job, ...extra }, transfer); });
}

/** Lets the processor use several cores, which a plain web host does not allow by itself. Only needed without a usable graphics chip. */
async function manyCores() {
  if (self.crossOriginIsolated || !("serviceWorker" in navigator) || sessionStorage.speinCores) return;
  sessionStorage.speinCores = "1";
  try { await navigator.serviceWorker.register("sw.js"); await navigator.serviceWorker.ready; if (!navigator.serviceWorker.controller) await new Promise(ok => { navigator.serviceWorker.addEventListener("controllerchange", ok, { once: true }); setTimeout(ok, 3000); }); location.reload(); await new Promise(() => {}); }
  catch { /* still works, only slower */ }
}
export function prepare() {
  return loading ??= (async () => {
    try {
      set({ stage: "downloading", done: 0, total: 0 });
      const force = new URLSearchParams(location.search).get("run");
      if (force === "wasm" || !await navigator.gpu?.requestAdapter().catch(() => null)) await manyCores();
      navigator.storage?.persist?.().catch(() => {});
      const how = await ask("load", { force });
      set({ stage: "ready", ...how });
    } catch (e) { loading = null; worker?.terminate(); worker = null; set({ stage: "error", message: e.message }); }
  })();
}
async function kept() {
  try { const box = await caches.open("spein-model-1"), { parts } = await json("model/model.json"); return (await Promise.all(parts.map(p => box.match(p.file)))).every(Boolean); }
  catch { return false; }
}

/** The box above the Record button until the speech model is ready. */
export function gate(el) {
  const text = el("p", {}), bar = el("b"), meter = el("div", { class: "meter wide", hidden: true }, bar);
  const go = el("button", { class: "btn main", type: "button", onclick: () => prepare() }, "Get Spein ready");
  const box = el("div", { class: "gate stack", role: "status" }, text, meter, go);
  const mb = n => Math.round(n / 1e6);
  const draw = s => {
    if (box.isConnected === false && box.dataset.seen) return watchers.delete(draw);
    box.dataset.seen = box.isConnected ? "1" : ""; box.hidden = s.stage === "ready"; meter.hidden = s.stage !== "downloading"; go.hidden = !["idle", "error"].includes(s.stage);
    if (s.stage === "idle") text.textContent = "First, your browser downloads Spein's speech model: about 200 MB, only the first time. Nothing is installed. Wi-Fi is best.";
    if (s.stage === "downloading") { text.textContent = s.total ? `Downloading the speech model: ${mb(s.done)} of ${mb(s.total)} MB` : "Starting the download…"; bar.style.transform = `scaleX(${s.total ? s.done / s.total : 0})`; }
    if (s.stage === "starting") text.textContent = "Starting the speech model. This can take up to a minute on a phone.";
    if (s.stage === "error") { text.textContent = s.message; go.textContent = "Try again"; }
  };
  watchers.add(draw); draw(state);
  if (state.stage === "idle") kept().then(yes => (yes || sessionStorage.speinCores) && state.stage === "idle" && prepare());
  return box;
}

async function decode(blob) {
  try {
    const sound = await new OfflineAudioContext(1, 1, SR).decodeAudioData(await blob.arrayBuffer()), out = new Float32Array(sound.length);
    for (let c = 0; c < sound.numberOfChannels; c++) sound.getChannelData(c).forEach((v, i) => { out[i] += v / sound.numberOfChannels; });
    return out;
  } catch { throw new Error("Spein could not read that file as audio."); }
}
function wav(audio) {
  const b = new DataView(new ArrayBuffer(44 + audio.length * 2)), word = (at, s) => [...s].forEach((c, i) => b.setUint8(at + i, c.charCodeAt(0)));
  word(0, "RIFF"); b.setUint32(4, 36 + audio.length * 2, true); word(8, "WAVEfmt "); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true);
  b.setUint32(24, SR, true); b.setUint32(28, SR * 2, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true); word(36, "data"); b.setUint32(40, audio.length * 2, true);
  audio.forEach((v, i) => b.setInt16(44 + i * 2, Math.max(-1, Math.min(1, v)) * 32767, true));
  return URL.createObjectURL(new Blob([b], { type: "audio/wav" }));
}
async function check(form) {
  const source = form.get("source"), text = form.get("text"), blob = form.get("audio"), logged = () => new Date().toISOString();
  if (blob.size > 20e6) throw new Error("That file is over 20 MB.");
  try {
    const audio = await decode(blob), url = wav(audio), r = await ask("check", { audio, text, jyutping: form.get("jyutping") }, [audio.buffer]);
    const id = `${Date.now()}-${++count}`, run = { id, time: logged(), source, source_label: SOURCES[source], note: "", text, model: MODEL, ...r };
    sounds.set(id, url); runs.unshift(run); entries.unshift({ event: "check", logged: run.time, ...run });
    return run;
  } catch (e) { entries.unshift({ event: "rejected", logged: logged(), source, text, reason: e.message }); throw e; }
}

export async function api(path, opts) {
  const [, name, id] = path.split("?")[0].split("/");
  if (name === "sentences") return json("data/sentences.json");
  if (name === "evaluation") return json("data/evaluation.json");
  if (name === "guess") {
    table ??= parseReadings(await (await fetch("data/readings.txt")).text());
    const text = new URLSearchParams(path.split("?")[1]).get("text"); return { jyutping: han(text).map(c => table.get(c)?.[0] ?? null) };
  }
  if (name === "check") return check(opts.body);
  if (name === "log") return entries;
  if (name === "runs" && !id) return runs;
  const run = runs.find(r => r.id === id);
  if (!run) throw new Error("This result is gone. Results are only kept until the page is closed or reloaded.");
  return run;
}
