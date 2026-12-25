// Runs the browser code on known clips and compares every mark with the Python version.
//   node tests/compare_online.mjs <clips folder> <python results.json> <model.onnx> <onnxruntime-web dist folder> [part] [parts]
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { check, Symbols, parseReadings, han } from "../online/engine.js";
const [, , clips, py, model, ortDir, part = "0", parts = "1"] = process.argv, root = new URL("../", import.meta.url);
const ort = await import(pathToFileURL(`${ortDir}/ort.node.min.mjs`).href);
ort.env.wasm.numThreads = 3; ort.env.logLevel = "error";
const sy = new Symbols(JSON.parse(readFileSync(new URL("models/char-ctc-4bit/vocab.json", root))), parseReadings(readFileSync(new URL("data/readings.txt", root), "utf8")));
const s = await ort.InferenceSession.create(new Uint8Array(readFileSync(model)), { executionProviders: ["wasm"] });
const run = async a => { const { logits } = await s.run({ audio: new ort.Tensor("float32", a, [1, a.length]) }); return { logits: logits.data, T: logits.dims[1] }; };
const wav = f => { const b = readFileSync(f), d = b.indexOf("data") + 8, n = (b.length - d) >> 1; return Float32Array.from({ length: n }, (_, i) => b.readInt16LE(d + 2 * i) / 32768); };
const want = JSON.parse(readFileSync(py)), out = [];
for (const [i, w] of want.entries()) {
  if (i % parts != part) continue;
  const r = await check(sy, run, wav(`${clips}/${w.file}`), w.text, w.jyutping);
  const got = { status: r.syllables.map(x => x.status), heard: r.syllables.map(x => x.heard) };
  out.push({ ...w, js: r, same: JSON.stringify(got.status) === JSON.stringify(w.status) && JSON.stringify(got.heard) === JSON.stringify(w.heard) && r.summary.score === w.score && r.transcript === w.transcript });
}
writeFileSync(`${clips}/js_${part}.json`, JSON.stringify(out));
const ms = out.map(o => o.js.steps[1].ms / o.js.seconds / 1000);
console.log(`part ${part}: ${out.filter(o => o.same).length} of ${out.length} clips identical; model ran at ${(ms.reduce((a, b) => a + b) / ms.length).toFixed(2)} x clip length`);
for (const o of out.filter(o => !o.same).slice(0, 6)) console.log("  ", o.file, "score", o.score, o.js.summary.score, o.status.map((x, k) => x === o.js.syllables[k].status && o.heard[k] === o.js.syllables[k].heard ? null : `${han(o.text)[k]} ${x}/${o.heard[k]} -> ${o.js.syllables[k].status}/${o.js.syllables[k].heard}`).filter(Boolean).join("; "));
