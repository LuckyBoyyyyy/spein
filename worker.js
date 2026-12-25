// Runs the speech model away from the page, so buttons and the progress bar keep working.
import { check, Symbols, parseReadings } from "./engine.js";
const STORE = "spein-model-1";
let ort, session, symbols, backend, info;
const get = async (path, kind) => { const r = await fetch(path); if (!r.ok) throw new Error(`Could not download ${path} (error ${r.status}).`); return r[kind](); };
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
const good = async (bytes, part) => bytes.length === part.bytes && hex(await crypto.subtle.digest("SHA-256", bytes)) === part.sha256;
const store = () => self.caches ? caches.open(STORE).catch(() => null) : null;

async function modelBytes(progress) {
  const all = new Uint8Array(info.bytes), box = await store(), queue = info.parts.map((p, i) => ({ ...p, at: info.parts.slice(0, i).reduce((a, x) => a + x.bytes, 0) }));
  let done = 0;
  const one = async part => {
    const kept = await box?.match(part.file);
    if (kept) {
      const bytes = new Uint8Array(await kept.arrayBuffer());
      if (await good(bytes, part)) { all.set(bytes, part.at); done += part.bytes; return progress(done, info.bytes); }
    }
    for (let attempt = 1; ; attempt++) {
      let got = 0;
      try {
        const r = await fetch(part.file);
        if (!r.ok) throw new Error(`error ${r.status}`);
        for (const reader = r.body.getReader(); ;) {
          const { done: end, value } = await reader.read();
          if (end) break;
          if (got + value.length > part.bytes) throw new Error("wrong size");
          all.set(value, part.at + got); got += value.length; done += value.length; progress(done, info.bytes);
        }
        const bytes = all.subarray(part.at, part.at + part.bytes);
        if (got !== part.bytes || !await good(bytes, part)) throw new Error("damaged download");
        await box?.put(part.file, new Response(bytes.slice())).catch(() => {});  // no room to keep it: it still works this time
        return;
      } catch (e) {
        done -= got; progress(done, info.bytes);
        if (attempt === 3) throw new Error(`The download stopped (${e.message}). Check your connection and try again.`);
        await new Promise(ok => setTimeout(ok, 800 * attempt));
      }
    }
  };
  await Promise.all([1, 2, 3].map(async () => { while (queue.length) await one(queue.shift()); }));
  return all;
}

async function run(audio) {
  const { logits } = await session.run({ audio: new ort.Tensor("float32", audio, [1, audio.length]) });
  return { logits: await logits.getData(), T: logits.dims[1] };
}

async function start(kind, progress) {
  const bytes = await modelBytes(progress);
  postMessage({ type: "stage", stage: "starting" });
  ort = await import(kind === "webgpu" ? "./ort/ort.webgpu.min.mjs" : "./ort/ort.wasm.min.mjs");
  ort.env.logLevel = "error";
  ort.env.wasm.wasmPaths = new URL("./ort/", import.meta.url).href;
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, Math.max(1, (navigator.hardwareConcurrency || 2) >> 1)) : 1;
  session = await ort.InferenceSession.create(bytes, { executionProviders: [kind] });
  backend = kind;
}

/** Some graphics chips give wrong answers. Compare one known clip with the expected output before trusting them. */
async function trusted() {
  const pcm = new Int16Array(await get("data/selftest.bin", "arrayBuffer")), want = await get("data/selftest.json", "json");
  const { logits, T } = await run(Float32Array.from(pcm, v => v / want.scale)), V = symbols.size;
  let same = 0, speech = 0, heard = 0;
  for (let t = 0; t < T; t++) {
    let k = 0; for (let i = 1; i < V; i++) if (logits[t * V + i] > logits[t * V + k]) k = i;
    same += k === want.top[t];
    if (!symbols.blank.includes(want.top[t])) { speech++; heard += k === want.top[t]; }
  }
  return T === want.top.length && same / T >= .95 && heard / speech >= .8;
}

async function load(force) {
  let last = 0;
  const progress = (n, of) => { const now = performance.now(); if (now - last > 80 || n === of) { last = now; postMessage({ type: "stage", stage: "downloading", done: n, total: of }); } };
  const [vocab, table, manifest] = await Promise.all([get("data/vocab.json", "json"), get("data/readings.txt", "text"), get("model/model.json", "json")]);
  symbols = new Symbols(vocab, parseReadings(table)); info = manifest;
  const gpu = force !== "wasm" && await navigator.gpu?.requestAdapter().catch(() => null);
  if (gpu) {
    try { await start("webgpu", progress); if (await trusted()) return; console.warn("Graphics chip gave wrong output, using the processor instead."); }
    catch (e) { console.warn("Graphics chip not usable, using the processor instead:", e.message); }
    await session?.release().catch(() => {}); session = null;
  }
  await start("wasm", progress);
}

const jobs = {
  async load({ force }) { await load(force); return { backend, threads: backend === "wasm" ? ort.env.wasm.numThreads : 0 }; },
  async check({ audio, text, jyutping }) {
    try { return { ...await check(symbols, run, audio, text, jyutping), backend }; }
    catch (e) {
      if (backend !== "webgpu" || e.constructor === Error && /recording|syllable|Jyutping|sentence/.test(e.message)) throw e;
      await start("wasm", () => {});  // the graphics chip gave up part-way: finish on the processor
      return { ...await check(symbols, run, audio, text, jyutping), backend };
    }
  },
};
onmessage = async ({ data }) => {
  try { postMessage({ type: "done", id: data.id, value: await jobs[data.job](data) }); }
  catch (e) { postMessage({ type: "failed", id: data.id, message: e.message || String(e) }); }
};
