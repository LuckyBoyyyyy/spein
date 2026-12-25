// The checking code from spein/*.py, rewritten to run inside a browser.
// tests/compare_online.mjs checks that both versions give the same marks.
export const SR = 16000, FRAME = 0.02, MAX_SECONDS = 20;
const ONSETS = ["ng", "gw", "kw", "b", "p", "m", "f", "d", "t", "n", "l", "g", "k", "h", "w", "z", "c", "s", "j"];
const TONES = { 1: ["high level", "55"], 2: ["high rising", "25"], 3: ["mid level", "33"], 4: ["low falling", "21"], 5: ["low rising", "23"], 6: ["low level", "22"] };
const GOOD = 0.50, WRONG = 0.20, QUIET = 0.30;
const PARTS = ["exact", "start", "ending", "tone"];

// ---------- small number helpers that match Python's ----------
const roundEven = x => { const f = Math.floor(x), d = x - f; return d > .5 || (d === .5 && f % 2) ? f + 1 : f; };
const to = (x, n) => Number(x.toFixed(n));
function percentile(values, q) {
  const v = Float64Array.from(values).sort(), at = (v.length - 1) * q / 100, i = Math.floor(at);
  return v[i] + (v[Math.min(i + 1, v.length - 1)] - v[i]) * (at - i);
}

// ---------- Jyutping ----------
const splits = new Map();
export function split(syl) {
  if (!splits.has(syl)) {
    const base = syl.slice(0, -1), tone = Number(syl.slice(-1));
    const on = ["m", "ng"].includes(base) ? null : ONSETS.find(o => base.startsWith(o) && base.length > o.length);
    splits.set(syl, on ? [on, base.slice(on.length), tone] : ["", base, tone]);
  }
  return splits.get(syl);
}
export function valid(syl) {
  if (!/^[a-z]+[1-6]$/.test(syl)) return false;
  const f = split(syl)[1];
  return f === "m" || f === "ng" || /^(aa|a|e|i|oe|eo|o|u|yu)(i|u|m|n|ng|p|t|k)?$/.test(f);
}
export function parseReadings(text) {
  const out = new Map();
  for (const line of text.split(/\r?\n/)) {
    const m = line.trim().match(/^(\S+)\s+(.*)$/);
    if (!m || line.startsWith("#")) continue;
    for (const ch of m[2]) { if (!out.has(ch)) out.set(ch, []); if (!out.get(ch).includes(m[1])) out.get(ch).push(m[1]); }
  }
  return out;
}
export const han = t => [...t.normalize("NFKC")].filter(c => c >= "\u3400" && c <= "\u9fff");
export function parse(text, jyutping) {
  const chars = han(text), sylls = jyutping.toLowerCase().split(/\s+/).filter(Boolean);
  if (!chars.length) throw new Error("The sentence has no Chinese characters.");
  if (chars.length !== sylls.length) throw new Error(`${chars.length} characters but ${sylls.length} syllables of Jyutping. They must match one to one.`);
  const out = sylls.map(s => s.split("/")), bad = out.flat().find(s => !valid(s));
  if (bad !== undefined) throw new Error(`Not a Jyutping syllable: ${bad}. Each needs letters and a tone number, like jyut6.`);
  return chars.map((c, i) => [c, out[i]]);
}

// ---------- the speech model's output, grouped by sound ----------
export class Symbols {
  constructor(vocab, readings) {
    this.size = Object.keys(vocab).length;
    this.blank = [vocab["[PAD]"], ...("|" in vocab ? [vocab["|"]] : [])];
    this.symbols = []; this.reads = new Map(); this.cache = new Map();
    for (const [sym, i] of Object.entries(vocab)) {
      this.symbols[i] = sym;
      const r = valid(sym) ? [sym] : readings.get(sym.normalize("NFKC")) ?? [];
      if (r.length) this.reads.set(i, r);
    }
    this.known = [...this.reads.keys()].sort((a, b) => a - b);
  }
  masks(syl) {
    if (!this.cache.has(syl)) {
      const [on, fi, tn] = split(syl), m = Object.fromEntries([...PARTS, "near"].map(k => [k, new Float32Array(this.size)]));
      for (const [i, reads] of this.reads) for (const r of reads) {
        const [o, f, t] = split(r), up = (k, v) => { if (v > m[k][i]) m[k][i] = v; };
        up("exact", +(r === syl)); up("start", +(o === on)); up("ending", +(f === fi)); up("tone", +(t === tn));
        up("near", (o === on ? 1 : .12) * (f === fi ? 1 : .12) * (t === tn ? 1 : .4));
      }
      this.cache.set(syl, m);
    }
    return this.cache.get(syl);
  }
  nearest(symbol, syl) {
    const e = split(syl); let best = null, top = -1;
    for (const r of this.reads.get(symbol)) { const s = split(r), v = (r === syl) * 4 + s.filter((x, i) => x === e[i]).length; if (v > top) { top = v; best = r; } }
    return best;
  }
}

/** Same loudness for every recording before it goes into the model. */
export function normalise(audio) {
  let mean = 0, sq = 0;
  for (const v of audio) mean += v;
  mean /= audio.length;
  for (const v of audio) sq += (v - mean) ** 2;
  const sd = Math.sqrt(sq / audio.length) + 1e-7;
  return Float32Array.from(audio, v => (v - mean) / sd);
}
export function softmax(logits, T, V) {
  const p = new Float64Array(T * V);
  for (let t = 0; t < T; t++) {
    let hi = -Infinity, sum = 0; const o = t * V;
    for (let i = 0; i < V; i++) if (logits[o + i] > hi) hi = logits[o + i];
    for (let i = 0; i < V; i++) sum += p[o + i] = Math.exp(logits[o + i] - hi);
    for (let i = 0; i < V; i++) p[o + i] /= sum;
  }
  return p;
}
function transcript(sy, p, T) {
  let out = "", last = -1;
  for (let t = 0; t < T; t++) {
    let k = 0; for (let i = 1; i < sy.size; i++) if (p[t * sy.size + i] > p[t * sy.size + k]) k = i;
    if (k !== last && !sy.blank.includes(k)) out += sy.symbols[k];
    last = k;
  }
  return out.replaceAll("[UNK]", "");
}

/** Viterbi over blank, s1, blank, s2, ... gives the frames each syllable occupies. */
function align(blank, emit, T, N) {
  const S = 2 * N + 1, back = new Uint8Array(T * S);
  const lp = (t, s) => Math.log((s % 2 ? emit[t * N + (s - 1) / 2] : blank[t]) + 1e-8);
  let score = new Float64Array(S).fill(-Infinity);
  score[0] = lp(0, 0); score[1] = lp(0, 1);
  for (let t = 1; t < T; t++) {
    const next = new Float64Array(S);
    for (let s = 0; s < S; s++) {
      let best = score[s], k = 0;
      if (s >= 1 && score[s - 1] > best) { best = score[s - 1]; k = 1; }
      if (s >= 2 && s % 2 && score[s - 2] > best) { best = score[s - 2]; k = 2; }
      back[t * S + s] = k; next[s] = best + lp(t, s);
    }
    score = next;
  }
  let s = score[S - 1] >= score[S - 2] ? S - 1 : S - 2;
  const spans = Array.from({ length: N }, () => [Infinity, 0]);
  for (let t = T - 1; t >= 0; t--) {
    if (s % 2) { const e = spans[(s - 1) / 2]; e[0] = Math.min(e[0], t); e[1] = Math.max(e[1], t + 1); }
    if (t) s -= back[t * S + s];
  }
  return spans;
}

function evidence(sy, p, a, b, syl) {
  const V = sy.size, mass = new Float64Array(V); let strength = 0;
  for (let t = a; t < b; t++) {
    for (let i = 0; i < V; i++) mass[i] += p[t * V + i];
    strength = Math.max(strength, 1 - sy.blank.reduce((x, i) => x + p[t * V + i], 0));
  }
  const total = sy.known.reduce((x, i) => x + mass[i], 0) + 1e-9, m = sy.masks(syl), out = { syllable: syl, strength };
  for (const k of PARTS) { let x = 0; for (const i of sy.known) x += mass[i] * m[k][i]; out[k] = x / total; }
  const heard = new Map();
  for (const i of [...sy.known].sort((x, y) => mass[y] - mass[x]).slice(0, 12)) { const r = sy.nearest(i, syl); heard.set(r, (heard.get(r) ?? 0) + mass[i] / total); }
  out.heard = [...heard].map(([r, v]) => [r, to(v, 3)]).sort((x, y) => y[1] - x[1]).slice(0, 4);
  return out;
}
export function listen(sy, p, T, expected) {
  const V = sy.size, N = expected.length;
  if (T < 2 * N) throw new Error("The recording is too short for this sentence.");
  const near = new Float64Array(T * N), gap = new Float64Array(T);
  expected.forEach((alts, n) => {
    const w = new Float32Array(V);
    for (const s of alts) sy.masks(s).near.forEach((v, i) => { if (v > w[i]) w[i] = v; });
    for (let t = 0; t < T; t++) { let x = 0; for (const i of sy.known) x += p[t * V + i] * w[i]; near[t * N + n] = x; }
  });
  for (let t = 0; t < T; t++) gap[t] = sy.blank.reduce((x, i) => x + p[t * V + i], 0);
  const found = align(gap, near, T, N).map(([a, b], n) => {
    let best = null;
    for (const s of expected[n]) { const e = evidence(sy, p, a, b, s); if (!best || to(e.exact, 2) > to(best.exact, 2)) best = e; }  // near ties go to the first listed
    return { ...best, frames: [a, b] };
  });
  return { found, transcript: transcript(sy, p, T), frames: T };
}

// ---------- pitch, for the drawing only ----------
const HOP = 160, WIN = 800, LOW = 75, HIGH = 550;
const hann = Float64Array.from({ length: WIN }, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / (WIN - 1)));
const lagAt = (x, lag) => { let s = 0; for (let i = 0; i + lag < WIN; i++) s += x[i] * x[i + lag]; return s; };
export function track(audio) {
  const n = Math.max(1, Math.floor(audio.length / HOP)), first = Math.floor(SR / HIGH), L = Math.floor(SR / LOW) - first;
  const win0 = lagAt(hann, 0), fix = Float64Array.from({ length: L }, (_, k) => lagAt(hann, first + k) / win0 + 1e-3);
  const logs = Float64Array.from({ length: L }, (_, k) => Math.log2(first + k)), lean = logs.map(v => .012 * (v - logs[0]));
  const strength = [], loud = new Float64Array(n), peak = new Float64Array(n), x = new Float64Array(WIN);
  for (let f = 0; f < n; f++) {
    let mean = 0;
    for (let i = 0; i < WIN; i++) mean += x[i] = audio[f * HOP + i - WIN / 2] ?? 0;
    mean /= WIN;
    for (let i = 0; i < WIN; i++) x[i] = (x[i] - mean) * hann[i];
    const e = lagAt(x, 0), row = new Float64Array(L);
    for (let k = 0; k < L; k++) row[k] = lagAt(x, first + k) / (e + 1e-9) / fix[k] - lean[k];
    strength.push(row); loud[f] = Math.sqrt(e / WIN); peak[f] = Math.max(...row);
  }
  const floor = .06 * percentile(loud, 95), voiced = Array.from(loud, (v, f) => peak[f] > .45 && v > floor);
  let best = strength[0]; const back = [null];
  for (let f = 1; f < n; f++) {
    const w = 1.5 * (voiced[f] && voiced[f - 1] ? 1 : .15), next = new Float64Array(L), from = new Uint16Array(L);
    for (let k = 0; k < L; k++) {
      let top = -Infinity, at = 0;
      for (let j = 0; j < L; j++) { const v = best[j] - w * Math.abs(logs[k] - logs[j]); if (v > top) { top = v; at = j; } }
      from[k] = at; next[k] = top + (voiced[f] ? strength[f][k] : 0);
    }
    back.push(from); best = next;
  }
  const hz = new Float64Array(n); let k = best.indexOf(Math.max(...best));
  for (let f = n - 1; f >= 0; f--) { hz[f] = voiced[f] ? SR / (first + k) : NaN; if (f) k = back[f][k]; }
  return hz;
}
const real = v => Array.from(v).filter(x => !Number.isNaN(x));
function semitones(hz) { const v = real(hz); if (!v.length) return hz; const mid = percentile(v, 50); return hz.map(x => 12 * Math.log2(x / mid)); }
function tidy(curve) { const v = real(curve); if (v.length < 3) return curve; const mid = percentile(v, 50); return curve.map(x => Math.abs(x - mid) > 6 ? NaN : x); }
function speakingRange(semis) {
  const v = real(semis); if (v.length < 5) return [-4, 4];
  const lo = percentile(v, 5), hi = percentile(v, 95), mid = (lo + hi) / 2, half = Math.max((hi - lo) / 2, 2.5);
  return [to(mid - half, 1), to(mid + half, 1)];
}

// ---------- marks ----------
function lazy([o1, f1], [o2, f2]) {
  if (f1 === f2 && ["n>l", "ng>", ">ng", "gw>g", "kw>k"].includes(`${o1}>${o2}`)) return true;
  if (o1 !== o2) return false;
  return (f1.endsWith("ng") && f2.endsWith("n") && f1.slice(0, -2) === f2.slice(0, -1)) || (f1.endsWith("k") && f2.endsWith("t") && f1.slice(0, -1) === f2.slice(0, -1));
}
export function mark(ev) {
  const exp = split(ev.syllable), heard = ev.heard.find(([h]) => h !== ev.syllable)?.[0] ?? null;
  const score = roundEven(100 * (.5 * ev.exact + (ev.start + ev.ending + ev.tone) / 6));
  if (ev.strength < QUIET) return { status: "missing", score: Math.min(score, 20), heard: null, wrong_part: null, habit: false, tip: "Spein could not hear this syllable. It may be missing or too quiet." };
  if (ev.exact >= GOOD) return { status: "good", score, heard: ev.syllable, wrong_part: null, habit: false, tip: "Matches the expected sound." };
  const got = split(heard), parts = ["start", "ending", "tone"].filter((_, i) => exp[i] !== got[i]), tips = [], on = o => o ? `“${o}”` : "no consonant";
  if (parts.includes("start")) tips.push(`Starts with ${on(exp[0])}, Spein heard ${on(got[0])}.`);
  if (parts.includes("ending")) tips.push(`Ends with “${exp[1]}”, Spein heard “${got[1]}”.`);
  if (parts.includes("tone")) tips.push(`Tone ${exp[2]} (${TONES[exp[2]][0]}), Spein heard tone ${got[2]} (${TONES[got[2]][0]}).`);
  const habit = lazy(exp, got);
  if (habit) tips.push("Many native speakers do this too (懶音).");
  return { status: ev.exact < WRONG ? "wrong" : "unsure", score, heard, wrong_part: parts, habit, tip: tips.join(" ") };
}
function sentence(marks) {
  const n = marks.length, c = Object.fromEntries(["good", "unsure", "wrong", "missing"].map(k => [k, marks.filter(m => m.status === k).length]));
  return { score: roundEven(marks.reduce((a, m) => a + m.score, 0) / n), syllables: n, ...c, off_script: c.good < .35 * n };
}

/** One full check. run(audio) must return { logits, T } from the speech model. */
export async function check(sy, run, audio, text, jyutping) {
  const steps = []; let t0 = performance.now();
  const step = (name, detail) => { const now = performance.now(); steps.push({ step: name, ms: Math.round(now - t0), detail }); t0 = now; };
  const expected = parse(text, jyutping), seconds = audio.length / SR;
  if (seconds < .4) throw new Error("The recording is too short.");
  if (seconds > MAX_SECONDS) throw new Error(`The recording is ${seconds.toFixed(0)} s long. Keep it under ${MAX_SECONDS} s.`);
  let peak = 0; for (const v of audio) peak = Math.max(peak, Math.abs(v));
  if (peak < .004) throw new Error("The recording is silent. Check that the right microphone is on.");
  step("Check the recording", `${seconds.toFixed(2)} s, peak level ${peak.toFixed(2)}`);
  const { logits, T } = await run(normalise(audio));
  step("Run the speech model", `${T} frames`);
  const res = listen(sy, softmax(logits, T, sy.size), T, expected.map(e => e[1]));
  step("Line up the syllables", `heard: ${res.transcript || "nothing"}`);
  const semis = semitones(track(audio));
  step("Track pitch", `${real(semis).length} of ${semis.length} frames voiced`);
  const at = res.found.map(f => f.frames[0] * FRAME);
  const syllables = res.found.map((f, i) => {
    const start = Math.max(0, at[i] - .05), end = Math.min(i + 1 < at.length ? at[i + 1] - .05 : seconds, start + .45), tone = split(f.syllable)[2];
    return { char: expected[i][0], expected: f.syllable, accepted: expected[i][1], ...mark(f), start: to(start, 2), end: to(end, 2),
      belief: { ...Object.fromEntries([...PARTS, "strength"].map(k => [k, to(f[k], 3)])), heard: f.heard },
      tone: { number: tone, name: TONES[tone][0], chao: TONES[tone][1] },
      pitch: Array.from(tidy(semis.slice(Math.trunc(start * 100), Math.trunc(end * 100))), v => Number.isNaN(v) ? null : to(v, 1)) };
  });
  const summary = sentence(syllables);
  step("Score", `${summary.good} of ${summary.syllables} good, score ${summary.score}`);
  return { transcript: res.transcript, seconds: to(seconds, 2), summary, syllables, steps, pitch_range: speakingRange(semis), total_ms: steps.reduce((a, s) => a + s.ms, 0) };
}
