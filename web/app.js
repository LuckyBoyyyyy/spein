const view = document.getElementById("view");
const live = document.getElementById("live");
const online = window.SPEIN_ONLINE ? await import("./online.js") : null;  // set only on the public website
let sentences = [], current = null, custom = { text: "", jyutping: "" }, fresh = null, stopEverything = () => {};

// ---------- helpers ----------
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (k === "class") n.className = v;
    else n.setAttribute(k, v === true ? "" : v);
  }
  n.append(...kids.flat().filter(k => k != null && k !== false));
  return n;
}
function svg(tag, props = {}, ...kids) {
  const n = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(props)) n.setAttribute(k, v);
  n.append(...kids);
  return n;
}
async function api(path, opts) {
  if (online) return online.api(path, opts);
  let r;
  try { r = await fetch(path, opts); } catch { throw new Error("Spein's server is not running. Open “Start Spein” again, then reload this page."); }
  const body = await r.json().catch(() => null);
  if (!r.ok) throw new Error(typeof body?.detail === "string" ? body.detail : `Something went wrong (error ${r.status}).`);
  return body;
}
const yue = (text, cls) => el("span", { lang: "yue", class: cls }, text);
const when = t => new Date(t).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const han = t => [...t.normalize("NFKC")].filter(c => c >= "\u3400" && c <= "\u9fff");
const tag = r => el("span", { class: "tag" + (r.source === "sample" ? " sample" : "") }, r.source_label);
const show = (...nodes) => view.replaceChildren(...nodes);

// ---------- squares ----------
const CIRCLE = "M 78 17 C 50 -3, 12 10, 9 50 C 6 88, 40 102, 68 95 C 98 86, 104 40, 84 21 C 74 11, 56 7, 42 11";
const SLASH = "M 16 90 C 40 66, 62 42, 92 14";
function pen(status) {
  if (status === "good" || !status) return null;
  return svg("svg", { class: "pen", viewBox: "0 0 104 104", "aria-hidden": "true" }, svg("path", { d: status === "missing" ? SLASH : CIRCLE }));
}
const NOTE = { good: "✓", unsure: "unsure", wrong: "heard", missing: "not heard" };
function markedSquare(s, i, pressed, onclick) {
  const word = { good: "correct", unsure: "unsure", wrong: "wrong", missing: "not heard" }[s.status];
  const b = el("button", { class: `sq ${s.status}`, type: "button", "aria-pressed": String(pressed), style: `--i:${i}`, onclick,
    "aria-label": `${s.char}, ${s.expected}, ${word}${s.heard && s.status !== "good" ? ", heard " + s.heard : ""}` },
    el("span", { class: "jp" }, s.expected),
    el("span", { class: "box" }, yue(s.char, "ch"), pen(s.status)),
    el("span", { class: "note" }, NOTE[s.status], s.heard && s.status !== "good" ? [el("br"), s.heard] : null));
  return el("li", {}, b);
}
const plainSquare = (c, jp) => el("li", { class: "sq" }, el("span", { class: "jp" }, jp ?? ""), el("span", { class: "box" }, yue(c, "ch")));

// ---------- practise ----------
async function practise() {
  if (!sentences.length) sentences = await api("api/sentences");
  current ??= sentences[0];
  const isCustom = current === custom;
  const list = el("ul", { class: "picker" },
    sentences.map(s => el("li", {}, el("button", { type: "button", "aria-pressed": String(s === current), onclick: () => { current = s; practise(); } },
      yue(s.text), el("small", { class: "soft" }, s.english)))),
    el("li", {}, el("button", { type: "button", "aria-pressed": String(isCustom), onclick: () => { current = custom; practise(); } },
      el("span", {}, "Use your own sentence"), el("small", { class: "soft" }, "Type any Cantonese sentence"))));

  const squares = el("ol", { class: "squares" });
  const draw = () => {
    const sy = current.jyutping.split(/\s+/);
    squares.replaceChildren(...han(current.text).map((c, i) => plainSquare(c, sy[i]?.split("/")[0])));
  };
  draw();
  const message = el("div");
  const say = (text, calm) => message.replaceChildren(text ? el("p", { class: "say" + (calm ? " calm" : ""), role: "alert" }, text) : "");

  show(el("div", { class: "practise" },
    el("section", { "aria-label": "Sentences" }, el("h2", {}, "Pick a sentence"), list),
    el("section", { class: "sheet stack" },
      el("div", {}, el("h1", {}, isCustom ? "Read your own sentence aloud" : "Read this aloud"), isCustom ? null : el("p", { class: "soft" }, current.english)),
      isCustom ? customFields(draw) : null,
      squares, online?.gate(el), recorder(say), message,
      online ? el("p", { class: "soft small" }, "Your recording is checked on this device. It is not uploaded or kept.") : null)));
}

function customFields(draw) {
  const jp = el("input", { value: custom.jyutping, spellcheck: "false", autocomplete: "off", oninput: e => { custom.jyutping = e.target.value; draw(); } });
  let timer;
  const text = el("input", { lang: "yue", value: custom.text, maxlength: 40, oninput: e => {
    custom.text = e.target.value; draw(); clearTimeout(timer);
    timer = setTimeout(async () => {
      if (!han(custom.text).length) return;
      const g = await api("api/guess?text=" + encodeURIComponent(custom.text));
      jp.value = custom.jyutping = g.jyutping.map(s => s ?? "?").join(" "); draw();
    }, 350);
  } });
  return el("div", { class: "stack" }, el("label", { class: "field" }, "Sentence in Chinese characters", text),
    el("label", { class: "field" }, "Jyutping, one syllable per character", jp),
    el("p", { class: "soft small" }, "Spein fills in the Jyutping from its own small table. Correct any syllable it got wrong, and replace every “?”."));
}

function recorder(say) {
  const MAX = 15;
  let rec = null, stream = null, ctx = null, frame = 0, started = 0, cancelled = false;
  const label = el("span", {}, "Record");
  const button = el("button", { class: "btn rec", type: "button", onclick: () => rec ? stop() : start() }, el("i", { "aria-hidden": "true" }), label);
  const bar = el("b"), clock = el("span", { class: "soft" });
  const meter = el("div", { class: "row", hidden: true }, el("div", { class: "meter" }, bar), clock);
  const file = el("input", { type: "file", accept: "audio/*,.opus,.m4a,.ogg", hidden: true, onchange: e => { if (e.target.files[0]) send(e.target.files[0], "file"); e.target.value = ""; } });
  const pick = el("button", { class: "btn", type: "button", onclick: () => file.click() }, "Use an audio file");
  const hear = el("button", { class: "btn", type: "button", onclick: () => {
    const voice = window.speechSynthesis?.getVoices().find(v => /^(zh|yue)[-_]HK/i.test(v.lang));
    if (!voice) return say("This browser has no Cantonese voice. Try Safari or Chrome on a Mac.", true);
    const u = new SpeechSynthesisUtterance(current.text);
    u.voice = voice; u.lang = voice.lang; u.rate = 0.8;
    speechSynthesis.cancel(); speechSynthesis.speak(u);
  } }, "Hear a computer voice");

  function ready() {
    if (online && !online.isReady()) return say("Spein needs its speech model first. Press “Get Spein ready” above, or wait for it to finish.", true), false;
    const n = han(current.text).length, s = current.jyutping.trim().split(/\s+/).filter(Boolean);
    if (!n) return say("Type a sentence first.", true), false;
    if (s.length !== n || s.includes("?")) return say(`The sentence has ${n} characters, so it needs ${n} Jyutping syllables.`, true), false;
    return true;
  }
  async function start() {
    if (!ready()) return;
    say(""); window.speechSynthesis?.cancel(); cancelled = false;
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return say("This browser cannot record. Open this page in Chrome or Safari instead.");
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true } }); }
    catch (e) {
      return say(e.name === "NotAllowedError" ? "The browser is blocking the microphone. Allow it for this page in the address bar, then press Record again."
        : "No microphone found. Plug one in, or use an audio file.");
    }
    if (cancelled) return release();
    const chunks = [];
    rec = new MediaRecorder(stream);
    rec.ondataavailable = e => chunks.push(e.data);
    rec.onstop = () => { const type = rec.mimeType; release(); if (!cancelled) send(new Blob(chunks, { type }), "mic"); };
    ctx = new AudioContext();
    const an = ctx.createAnalyser(); an.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(an);
    const buf = new Float32Array(an.fftSize);
    rec.start(); started = performance.now();
    button.classList.add("on"); label.textContent = "Stop and check"; meter.hidden = false; pick.disabled = hear.disabled = true;
    live.textContent = "Recording";
    const tick = () => {
      an.getFloatTimeDomainData(buf);
      const loud = Math.sqrt(buf.reduce((a, v) => a + v * v, 0) / buf.length), t = (performance.now() - started) / 1000;
      bar.style.transform = `scaleX(${Math.min(1, loud * 6)})`;
      clock.textContent = `${t.toFixed(0)} s`;
      if (t > MAX) return stop();
      frame = requestAnimationFrame(tick);
    };
    tick();
  }
  const stop = () => rec?.state === "recording" && rec.stop();
  function release() {
    cancelAnimationFrame(frame); stream?.getTracks().forEach(t => t.stop()); ctx?.close(); rec = stream = ctx = null;
    button.classList.remove("on"); label.textContent = "Record"; meter.hidden = true; pick.disabled = hear.disabled = false;
  }
  stopEverything = () => { cancelled = true; window.speechSynthesis?.cancel(); rec ? rec.stop() : stream && release(); };

  async function send(blob, source) {
    if (!ready()) return;
    say(""); button.disabled = pick.disabled = true; label.textContent = "Checking…"; live.textContent = "Checking";
    const form = new FormData();
    form.append("audio", blob, "recording"); form.append("text", current.text); form.append("jyutping", current.jyutping.trim()); form.append("source", source);
    try { const r = await api("api/check", { method: "POST", body: form }); fresh = r.id; location.hash = "#/run/" + r.id; }
    catch (e) { say(e.message); button.disabled = pick.disabled = false; label.textContent = "Record"; }
  }
  return el("div", { class: "stack" }, el("div", { class: "row" }, button, pick, hear, file), meter);
}

// ---------- one result ----------
async function result(id) {
  const r = await api("api/runs/" + id), s = r.summary;
  if (!sentences.length) sentences = await api("api/sentences");
  const audio = el("audio", { src: online ? online.audioUrl(id) : `api/runs/${id}/audio`, preload: "auto" });
  let timer = null;
  const play = (a = 0, b = null) => {
    clearInterval(timer); audio.currentTime = a;
    audio.play().then(() => { if (b !== null) timer = setInterval(() => { if (audio.currentTime >= b || audio.paused) { audio.pause(); clearInterval(timer); } }, 15); }).catch(() => {});
  };
  let chosen = Math.max(0, r.syllables.findIndex(x => x.status !== "good"));
  const isNew = fresh === id; fresh = null;
  const squares = el("ol", { class: "squares" + (isNew ? " fresh" : "") }), detail = el("section", { class: "sheet", "aria-live": "polite" });
  const draw = () => {
    squares.replaceChildren(...r.syllables.map((x, i) => markedSquare(x, i, i === chosen, () => { squares.classList.remove("fresh"); chosen = i; draw(); squares.children[i].firstChild.focus(); })));
    detail.replaceChildren(syllableDetail(r.syllables[chosen], r.pitch_range, play));
  };
  draw();
  const again = () => {
    const known = sentences.find(x => x.text === r.text);
    if (known) current = known; else { custom = { text: r.text, jyutping: r.syllables.map(x => x.accepted.join("/")).join(" ") }; current = custom; }
    location.hash = "#/";
  };
  const left = s.syllables - s.good;
  show(el("div", { class: "stack" },
    el("section", { class: "sheet stack" },
      el("div", { class: "verdict" },
        el("div", {}, el("h1", {}, left ? `${s.good} of ${s.syllables} syllables right` : `All ${s.syllables} syllables right`),
          el("p", { class: "soft" }, tag(r), " ", when(r.time), r.note ? `. ${r.note}` : "")),
        el("p", { class: "score", "aria-label": `Score ${s.score} out of 100` }, el("b", {}, String(s.score)), " /100")),
      s.off_script ? el("p", { class: "say calm" }, "Most of this did not match. Was a different sentence read, or was it very noisy?") : null,
      squares,
      el("div", { class: "row" }, el("button", { class: "btn main", type: "button", onclick: again }, "Try this sentence again"),
        el("button", { class: "btn", type: "button", onclick: () => play() }, "Play the recording")),
      el("p", { class: "soft" }, "What the speech model heard: ", yue(r.transcript || "nothing"))),
    detail, audio));
  if (isNew) live.textContent = `${s.good} of ${s.syllables} syllables right`;
  stopEverything = () => { clearInterval(timer); audio.pause(); };
}

const cut = syl => {
  const m = syl.match(/^(ng|gw|kw|[bpmfdtnlgkhwzcsj])?(.*)([1-6])$/);
  if (["m", "ng"].includes(syl.slice(0, -1))) return ["", syl.slice(0, -1), syl.slice(-1)];
  return [m[1] ?? "", m[2], m[3]];
};
function syllableDetail(x, range, play) {
  const want = cut(x.expected), got = x.heard ? cut(x.heard) : [null, null, null];
  const line = (name, i) => el("tr", {}, el("th", { scope: "row" }, name), el("td", {}, want[i] || "none"),
    el("td", { class: got[i] !== null && got[i] !== want[i] ? "off" : "" }, got[i] === null ? "nothing clear" : got[i] || "none"));
  return el("div", { class: "detail" },
    el("div", {}, el("h2", {}, yue(x.char), ` ${x.expected}`), el("p", {}, x.tip),
      el("table", { class: "parts" }, el("thead", {}, el("tr", {}, el("th", {}, ""), el("th", { scope: "col" }, "Expected"), el("th", { scope: "col" }, "Heard"))),
        el("tbody", {}, line("Start", 0), line("Ending", 1), line("Tone", 2))),
      el("p", { style: "margin-top:16px" }, el("button", { class: "btn", type: "button", onclick: () => play(x.start, x.end) }, "Play this syllable"))),
    el("div", {}, el("h2", {}, "Your pitch"), pitchChart(x, range),
      el("p", { class: "small" }, el("span", { class: "key" }, el("i"), "You"), el("span", { class: "key" }, el("i", { class: "t" }), `Tone ${x.tone.number}, ${x.tone.name}`)),
      el("p", { class: "soft small" }, "This drawing helps you see the tone. It does not change the mark.")));
}

function pitchChart(x, [lo, hi]) {
  const W = 460, H = 210, L = 44, R = 12, T = 14, B = 14, n = x.pitch.length;
  const Y = v => T + (H - T - B) * (1 - Math.max(-.04, Math.min(1.04, v)));
  const X = t => L + (W - L - R) * t;
  const c = svg("svg", { class: "chart", viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": `Pitch of ${x.char} compared with tone ${x.tone.number}` });
  for (let i = 0; i < 5; i++) c.append(svg("line", { x1: L, x2: W - R, y1: Y(i / 4), y2: Y(i / 4), stroke: "#dbe4e0" }));
  const word = (t, y) => { const e = svg("text", { x: 0, y: y + 5 }); e.textContent = t; return e; };
  c.append(word("high", Y(1)), word("low", Y(0)));
  const [a, b] = [...x.tone.chao].map(d => (d - 1) / 4);
  c.append(svg("line", { x1: X(.06), x2: X(.94), y1: Y(a), y2: Y(b), stroke: "#bfdccf", "stroke-width": 16, "stroke-linecap": "round" }));
  const voiced = x.pitch.map((v, i) => v === null ? null : i).filter(i => i !== null);
  if (voiced.length < 3) { const e = svg("text", { x: W / 2, y: H / 2 + 5, "text-anchor": "middle" }); e.textContent = "No clear pitch in this syllable"; c.append(e); return c; }
  const first = voiced[0], span = Math.max(1, voiced.at(-1) - first);
  let d = "", prev = null;
  for (const i of voiced) { d += `${prev !== null && i - prev <= 3 ? "L" : "M"}${X(.06 + .88 * (i - first) / span).toFixed(1)} ${Y((x.pitch[i] - lo) / (hi - lo)).toFixed(1)}`; prev = i; }
  c.append(svg("path", { d, fill: "none", stroke: "#1c2630", "stroke-width": 3, "stroke-linejoin": "round", "stroke-linecap": "round" }));
  return c;
}

// ---------- past runs ----------
async function runs() {
  const all = await api("api/runs");
  show(el("div", { class: "sheet stack" }, el("h1", {}, "Past runs"),
    el("p", { class: "soft" }, online ? "The checks from this visit. They are only on this device, and they go when you close or reload the page."
      : "Every row is a check Spein really ran. Rows tagged “Sample” used a computer voice, not a person."),
    all.length ? el("div", { class: "scroll" }, el("table", { class: "list" },
      el("thead", {}, el("tr", {}, ["Sentence", "Who spoke", "When"].map(h => el("th", { scope: "col" }, h)), el("th", { scope: "col", class: "num" }, "Right"), el("th", { scope: "col", class: "num" }, "Score"))),
      el("tbody", {}, all.map(r => el("tr", {}, el("td", {}, el("a", { href: "#/run/" + r.id }, yue(r.text)), r.note ? el("div", { class: "soft small" }, r.note) : null),
        el("td", {}, tag(r)), el("td", {}, when(r.time)), el("td", { class: "num" }, `${r.summary.good} of ${r.summary.syllables}`), el("td", { class: "num" }, String(r.summary.score)))))))
      : el("p", {}, "Nothing yet. ", el("a", { href: "#/" }, "Record your first sentence."))));
}

// ---------- accuracy ----------
async function accuracy() {
  const e = await api("api/evaluation");
  if (!e) return show(el("div", { class: "sheet" }, el("h1", {}, "Not measured yet"), el("p", {}, "Run the evaluation described in the README.")));
  const p = e.planted, pct = (a, b) => Math.round(100 * a / b) + "%";
  const fact = (big, head, body) => el("div", {}, el("b", {}, big), el("p", {}, head), el("p", { class: "soft small" }, body));
  const kinds = [["start", "Wrong start"], ["ending", "Wrong ending"], ["tone", "Wrong tone"]];
  show(el("div", { class: "stack" },
    el("section", { class: "sheet stack" }, el("h1", {}, "How accurate is it?"),
      el("p", { class: "soft" }, `Measured ${when(e.time)} on audio where the right answer was known. It has not been tested on children or on learners. The limits for right and wrong were chosen on these same clips, so new speech will probably do worse.`),
      el("div", { class: "facts" },
        fact(`${p.caught} of ${p.n}`, "planted mistakes caught", "Sample: a computer voice read each sentence with one syllable swapped for a wrong one."),
        fact(`${e.clean.flagged} of ${e.clean.syllables}`, "correct syllables marked by mistake, computer voice", "Sample: the same voice reading the practice sentences correctly."),
        fact(`${e.human.flagged} of ${e.human.syllables}`, "correct syllables marked by mistake, real people", "Twelve public recordings of adults reading formal written Chinese, which is harder than the practice sentences."))),
    el("section", { class: "sheet stack" }, el("h2", {}, "Planted mistakes caught, by type"),
      el("div", { class: "bars" }, kinds.flatMap(([k, name]) => { const v = p.by_kind[k]; return [el("span", {}, name),
        el("span", { class: "track", title: `${v.caught} of ${v.n} caught (${pct(v.caught, v.n)})` }, el("i", { style: `width:${100 * v.caught / v.n}%` })), el("span", { class: "num" }, `${v.caught} of ${v.n}`)]; }))),
    el("section", { class: "sheet stack" }, el("h2", {}, "Every planted mistake"),
      el("div", { class: "scroll" }, el("table", { class: "list" }, el("thead", {}, el("tr", {}, ["Syllable", "Should be", "Voice said", "Spein heard", "Caught"].map(h => el("th", { scope: "col" }, h)))),
        el("tbody", {}, p.rows.map(r => el("tr", {}, el("td", {}, yue(r.char), " in ", yue(r.sentence)), el("td", {}, r.expected), el("td", {}, r.said), el("td", {}, r.heard ?? "nothing clear"), el("td", { class: r.caught ? "" : "off" }, r.caught ? "Yes" : "Missed")))))))));
}

// ---------- log ----------
async function log() {
  const all = await api("api/log");
  const entry = e => {
    if (e.event === "check") return el("details", {}, el("summary", {}, el("time", {}, when(e.logged)), yue(e.text), ` ${e.summary.good} of ${e.summary.syllables} right, ${(e.total_ms / 1000).toFixed(1)} s `, tag({ source: e.source, source_label: { mic: "Live microphone", file: "Uploaded recording", sample: "Sample: computer voice", public: "Public human clip (FLEURS)" }[e.source] })),
      el("table", { class: "list" }, el("tbody", {}, e.steps.map(s => el("tr", {}, el("td", {}, s.step), el("td", {}, s.detail), el("td", { class: "num" }, `${s.ms} ms`))))), el("p", { class: "small" }, el("a", { href: "#/run/" + e.id }, "Open this result")));
    const text = e.event === "evaluation" ? `Accuracy test: planted mistakes caught ${e.planted_caught}, false alarms ${e.false_alarms_sample_voice} (sample voice) and ${e.false_alarms_public_humans} (real people)` : `Not checked: ${e.reason}`;
    return el("details", {}, el("summary", {}, el("time", {}, when(e.logged)), text), el("pre", { class: "small scroll" }, JSON.stringify(e, null, 1)));
  };
  show(el("div", { class: "sheet stack log" }, el("h1", {}, "Log"), el("p", { class: "soft" }, online ? "What Spein did during this visit, newest first. It goes when you close or reload the page."
    : "Written by the program as it runs, newest first. The raw file is runs/log.jsonl."), all.length ? el("div", {}, all.map(entry)) : el("p", {}, "Nothing logged yet.")));
}

// ---------- routing ----------
async function route() {
  stopEverything(); stopEverything = () => {};
  const [, page = "", id] = location.hash.split("/");
  const name = { "": "practise", run: "runs" }[page] ?? page;
  document.querySelectorAll("[data-nav]").forEach(a => a.dataset.nav === name ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"));
  try {
    await ({ "": practise, run: () => result(id), runs, accuracy, log }[page] ?? practise)();
  } catch (e) { show(el("div", { class: "sheet stack" }, el("h1", {}, "That did not load"), el("p", {}, e.message))); }
  window.scrollTo(0, 0);
}
addEventListener("hashchange", route);
if ("speechSynthesis" in window) speechSynthesis.getVoices();
route();
