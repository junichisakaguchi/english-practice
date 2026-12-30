import { StudyClock } from "./activity.js?v=6";
const $ = (id) => document.getElementById(id);
import { connect } from "./cloud.js?v=9";
import { normalize, questionId as id, book } from "./sync.js?v=6";
import { fsrs, createEmptyCard } from "./vendor.js";
const day = 86400000;
const modes = ["unit", "random", "multi", "all", "due"];
const engine = fsrs({
  request_retention: 0.9,
  enable_fuzz: false,
});
function schedule(c, g, now) {
  const date = new Date(now);
  const card = c?.fsrsCard
    ? {
        ...c.fsrsCard,
        due: new Date(c.fsrsCard.due),
        last_review: c.fsrsCard.last_review
          ? new Date(c.fsrsCard.last_review)
          : undefined,
      }
    : createEmptyCard(date);
  const next = engine.repeat(card, date)[g].card;
  return {
    fsrsCard: next,
    due: next.due.getTime(),
    interval: Math.max(0, (next.due.getTime() - now) / day),
  };
}
const journal = await connect(apply, schedule);
if (!journal) await new Promise(() => {});
const clock = new StudyClock((e) => journal.activity.send(e));
const pauseStudy = () => {
  clock.pause();
  stopAudio();
};
document.addEventListener("visibilitychange", () =>
  document.hidden ? pauseStudy() : clock.resume(),
);
addEventListener("pagehide", pauseStudy);
addEventListener("pageshow", () => {
  if (!document.hidden) clock.resume();
});
for (const ev of ["pointerdown", "keydown", "touchstart", "scroll"])
  document.addEventListener(
    ev,
    () => {
      if (!document.hidden && clock.run) clock.activity();
    },
    { capture: true, passive: true },
  );
setInterval(() => {
  if (!clock.run) return;
  if (document.hidden) return pauseStudy();
  if (activeUtterance && window.speechSynthesis?.speaking) clock.activity();
  else clock.tick();
  $("idle").hidden = !clock.idle;
}, 5000);
let saved = structuredClone(journal.state.snapshot);
function apply(remote) {
  if (!$("study").hidden || !$("library").hidden || !$("done").hidden)
    return false;
  const s = structuredClone(remote);
  if (!$("volume").hidden || !$("lesson").hidden)
    Object.assign(s.settings, {
      material: $("material").value,
      mode: $("mode").value,
      unit: $("unit").value,
      units: selectedUnits(),
    });
  data = s.data;
  history = s.history;
  cards = Object.assign(Object.create(null), s.cards);
  settings = s.settings;
  pending = s.session;
  $("accent").value = settings.accent || "en-US";
  $("repeat").value = settings.repeat || "1";
  $("auto").checked = settings.auto !== false;
  init();
  if (!$("records").hidden) records();
  return true;
}
let data = saved.data || [],
  elapsed = 0;
let history = saved.history || [];
let cards = Object.assign(
  Object.create(null),
  Object.fromEntries(
    Object.entries(saved.cards || {}).filter(([k, v]) => v.fsrsCard),
  ),
);
let settings = saved.settings || {};
let pending = saved.session || null;
let queue = [],
  i = 0,
  shown = 0;
let mode = "unit";
let audioToken = 0;
let activeUtterance = null;

$("accent").value = settings.accent || "en-US";
$("repeat").value = settings.repeat || "1";
$("auto").checked = settings.auto !== false;

function snapshot() {
  settings = {
    ...settings,
    accent: $("accent").value,
    repeat: $("repeat").value,
    auto: $("auto").checked,
  };
  return {
    version: 2,
    data,
    history,
    cards,
    settings,
    session: pending,
  };
}

function save() {
  try {
    journal.save(snapshot());
    return true;
  } catch (e) {
    $("status").textContent =
      "端末への保存に失敗しました。バックアップを保存してください。";
    return false;
  }
}

function checkpoint() {
  pending =
    i < queue.length
      ? {
          mode,
          elapsed,
          timingVersion: 1,
          ids: queue.map(id),
          i,
        }
      : null;
  $("resume").hidden = !pending;
  return save();
}

function shuffle(items) {
  let a = [...items];
  for (let j = a.length - 1; j > 0; j--) {
    let k = Math.floor(Math.random() * (j + 1));
    [a[j], a[k]] = [a[k], a[j]];
  }
  return a;
}

function selectedUnits() {
  return [...$("unitList").querySelectorAll("input:checked")].map(
    (x) => x.value,
  );
}

function scope() {
  return data.filter(
    (q) => !$("material").value || book(q) === $("material").value,
  );
}
function updateCount() {
  let units = selectedUnits();
  if ($("mode").value === "multi") $("begin").disabled = !units.length;
  $("selectedCount").textContent =
    units.length +
    "単元・" +
    scope().filter((q) => units.includes(q.unit)).length +
    "問を選択中";
}

function init() {
  const books = [...new Set(data.map(book))];
  $("material").replaceChildren(
    new Option("すべての教材", ""),
    ...books.map((b) => new Option(b, b)),
  );
  $("books").replaceChildren(...books.map((b) => new Option(b, b)));
  if (books.includes(settings.material))
    $("material").value = settings.material;
  let old = $("unit").value;
  let units = [...new Set(scope().map((q) => q.unit))];
  $("unit").replaceChildren(...units.map((u) => new Option(u, u)));
  if (units.includes(old)) $("unit").value = old;
  $("unitList").replaceChildren();
  units.forEach((u) => {
    let label = document.createElement("label");
    label.className = "unitRow";
    let input = document.createElement("input");
    input.type = "checkbox";
    input.value = u;
    input.onchange = updateCount;
    label.append(
      input,
      document.createTextNode(
        " " + u + "（" + scope().filter((q) => q.unit === u).length + "問）",
      ),
    );
    $("unitList").append(label);
  });

  $("mode").value = modes.includes(settings.mode) ? settings.mode : "unit";
  if (units.includes(settings.unit)) $("unit").value = settings.unit;
  for (let x of $("unitList").querySelectorAll("input"))
    x.checked = settings.units?.includes(x.value) || false;
  updateMode();
  updateCount();
  refresh();
}
function updateMode() {
  let m = $("mode").value;
  $("singleUnit").hidden = !["unit", "random"].includes(m);
  $("multiUnit").hidden = m !== "multi";
}
$("mode").onchange = updateMode;

$("selectAll").onclick = () => {
  $("unitList")
    .querySelectorAll("input")
    .forEach((x) => (x.checked = true));
  updateCount();
  $("form").onchange();
};
$("clearAll").onclick = () => {
  $("unitList")
    .querySelectorAll("input")
    .forEach((x) => (x.checked = false));
  updateCount();
  $("form").onchange();
};

function load(m) {
  let selected = selectedUnits();
  if (m === "multi" && !selected.length) {
    $("status").textContent = "対象単元を選択してください。";
    return;
  }
  stopAudio();
  $("status").textContent = "";
  mode = m;
  i = 0;
  if (m === "due") {
    queue = data
      .filter((q) => cards[id(q)]?.due <= Date.now())
      .sort((a, b) => cards[id(a)].due - cards[id(b)].due);
  } else if (m === "all") {
    queue = shuffle(scope());
  } else if (m === "multi") {
    queue = shuffle(scope().filter((q) => selected.includes(q.unit)));
  } else {
    queue = scope().filter((q) => q.unit === $("unit").value);
    if (m === "random") queue = shuffle(queue);
  }

  elapsed = 0;
  if (!queue.length) return refresh();
  checkpoint();
  show();
}
function resumeSession() {
  if (
    !pending ||
    !Array.isArray(pending.ids) ||
    !Number.isInteger(pending.i) ||
    pending.i < 0 ||
    pending.i >= pending.ids.length ||
    !modes.includes(pending.mode)
  )
    return false;
  const lookup = new Map(data.map((q) => [id(q), q]));
  const restored = pending.ids.map((k) => lookup.get(k));
  if (restored.some((q) => !q)) return false;
  queue = restored;
  i = pending.i;
  mode = pending.mode;

  elapsed = pending.timingVersion === 1 ? pending.elapsed || 0 : 0;
  show();
  return true;
}
$("resume").onclick = resumeSession;
function stopAudio() {
  audioToken++;
  if (window.speechSynthesis) speechSynthesis.cancel();
  activeUtterance = null;
}

function playAudio() {
  let q = queue[i];
  if (!q) return;
  if (!window.speechSynthesis) {
    $("status").textContent = "このブラウザは音声再生に対応していません。";
    return;
  }
  stopAudio();
  const token = audioToken;
  let remaining = Number($("repeat").value);
  let lang = $("accent").value;
  function playNext() {
    if (token !== audioToken || remaining <= 0) return;
    remaining--;
    let u = new SpeechSynthesisUtterance(q.en);
    activeUtterance = u;
    u.lang = lang;
    u.rate = 1;
    u.pitch = 1;
    u.volume = 1;
    let voices = speechSynthesis.getVoices();
    let voice = voices.find((v) => v.lang === lang);
    if (voice) u.voice = voice;
    u.onend = () => {
      if (token === audioToken && !document.hidden) clock.activity();
      if (token === audioToken && remaining > 0) {
        setTimeout(playNext, 500);
      }
    };
    u.onerror = (e) => {
      if (token !== audioToken) return;
      if (e.error !== "canceled" && e.error !== "interrupted") {
        $("status").textContent =
          "音声を再生できませんでした。再生ボタンを押してください。";
      }
    };
    speechSynthesis.speak(u);
  }
  playNext();
}

$("speak").onclick = playAudio;
$("stop").onclick = stopAudio;
["accent", "repeat", "auto"].forEach((k) => {
  $(k).onchange = () => {
    stopAudio();
    save();
  };
});

// Use the target construction, including when review hides the unit name.
function patternHint({ unit, en }) {
  if (/\bSVOO\b/i.test(unit)) return "SVOO";
  if (/\bSVO\s*[＋+]\s*(?:to|for)\b/i.test(unit)) return "SVO";
  // Only the embedded phrase alternates in these exercises.
  if (/\bto give to my brother\b/i.test(en)) return "give の部分は SVO";
  if (/\bteaching Japanese to foreigners\b/i.test(en))
    return "teaching の部分は SVO";
  const clause = en.split(/[.!?—]/)[0];
  if (
    /\b(?:give|gave|lend|lent|show|showed|send|sent|bring|brought|teach|taught|tell|told|buy|bought|make|made|cook|cooked) (?:\(get\) )?(?:me|you|him|her|us|them) (?:a|an|the|some|my|your|his|her|our|their|this|that)\b/i.test(
      clause,
    )
  )
    return "SVOO";
  if (
    /\b(?:give|gave|lend|lent|show|showed|send|sent|bring|brought|teach|taught|tell|told) .+ to (?:me|you|him|her|us|them)$/i.test(
      clause,
    ) ||
    /\b(?:buy|bought|make|made|cook|cooked) .+ for (?:me|you|him|her|us|them)$/i.test(
      clause,
    )
  )
    return "SVO";
  return "";
}

function show() {
  stopAudio();
  if (i === queue.length) return finish();
  page("study");
  $("paper").scrollTop = 0;
  $("progress").textContent = i + 1 + " / " + queue.length;
  $("bar").max = queue.length;
  $("bar").value = i;
  $("hint").textContent = ["unit", "random"].includes(mode)
    ? queue[i].unit
    : "";
  const pattern = patternHint(queue[i]);
  $("pattern").hidden = !pattern;
  $("pattern").textContent = pattern;
  if (pattern && $("hint").textContent.includes(pattern))
    $("hint").textContent = "";
  $("question").textContent = queue[i].ja;
  $("answerTime").hidden = true;
  $("reveal").hidden = false;
  $("answer").hidden = true;
  $("ratings").hidden = true;
  $("audio").hidden = true;
  if (!clock.run) {
    clock.start();
    clock.total = elapsed;
  } else clock.question();
  if (document.hidden) clock.pause();
  $("idle").hidden = true;
}

async function showExplanations(qid) {
  const panel = document.createElement("details");
  panel.hidden = true;
  $("explanations").replaceChildren(panel);
  try {
    const rows = await journal.explanations(qid);
    if (!panel.isConnected || !rows?.length) return;
    const summary = document.createElement("summary");
    summary.textContent = "ChatGPTの解説・別解";
    panel.append(summary);
    for (const { question_text, explanation, alternatives } of rows) {
      const list = Array.isArray(alternatives) ? alternatives : [alternatives];
      const entry = document.createElement("dl");
      for (const [label, value] of [
        ["質問", question_text],
        ["解説", explanation],
        ["正しい別解", list.filter(Boolean).join("\n")],
      ]) {
        if (!value) continue;
        const title = document.createElement("dt");
        title.textContent = label;
        const body = document.createElement("dd");
        body.textContent = value;
        entry.append(title, body);
      }
      if (entry.childElementCount) panel.append(entry);
    }
    panel.hidden = !panel.querySelector("dl");
  } catch {
    // Optional content must never block grading, including offline.
    panel.remove();
  }
}

$("reveal").onclick = () => {
  let q = queue[i];
  if (!q) return;
  shown = Date.now();
  clock.reveal();
  $("answerTime").textContent =
    `回答時間 ${(clock.answer / 1000).toFixed(1)}秒`;
  $("answerTime").hidden = false;
  $("answer").textContent = q.en;
  $("answer").hidden = false;
  $("ratings").hidden = false;
  $("audio").hidden = false;
  void showExplanations(id(q));
  const paper = $("paper"),
    audio = $("audio");
  if (
    audio.getBoundingClientRect().bottom > paper.getBoundingClientRect().bottom
  )
    paper.scrollTop += Math.min(
      audio.getBoundingClientRect().top - paper.getBoundingClientRect().top,
      audio.getBoundingClientRect().bottom -
        paper.getBoundingClientRect().bottom +
        12,
    );
  $("reveal").hidden = true;
  if ($("auto").checked) playAudio();
  [...$("ratings").children].forEach((b, n) => {
    b.innerHTML =
      "<b>" +
      labels[n][0] +
      "</b>" +
      labels[n].slice(2) +
      "<small>" +
      formatInterval(schedule(cards[id(q)], n + 1, shown).interval) +
      "</small>";
  });
};

function formatInterval(d) {
  return d < 1
    ? Math.max(1, Math.round(d * 1440)) + "分"
    : Math.round(d) + "日";
}

const labels = ["× 出なかった", "△ 迷った", "○ すらすら", "◎ 即答"];

labels.forEach((label, n) => {
  let b = document.createElement("button");
  b.textContent = label;
  b.onclick = () => {
    let q = queue[i];
    if (!q || $("ratings").hidden) return;
    stopAudio();
    let now = Date.now(),
      k = id(q);
    cards[k] = schedule(cards[k], n + 1, now);
    clock.tick();
    history.push({
      answerId: crypto.randomUUID(),
      id: k,
      unit: q.unit,
      ja: q.ja,
      rating: n + 1,
      seconds: clock.answer / 1000,
      timingVersion: 1,
      runId: clock.run,
      activeReviewMs: clock.review,
      date: new Date(now).toISOString(),
      due: new Date(cards[k].due).toISOString(),
      mode: mode,
    });
    elapsed = clock.total;
    i++;
    checkpoint();
    show();
  };
  $("ratings").append(b);
});

function validData(d) {
  return (
    Array.isArray(d) &&
    d.length > 0 &&
    d.every(
      (x) => x && ["unit", "ja", "en"].every((k) => typeof x[k] === "string"),
    ) &&
    new Set(d.map((q) => String(id(q)))).size === d.length
  );
}

$("file").onchange = async () => {
  try {
    let d = JSON.parse(await $("file").files[0].text());
    if (!validData(d)) throw Error();
    stopAudio();
    register(d);
    init();
    if (save()) $("status").textContent = d.length + "問を読み込みました";
  } catch (e) {
    $("status").textContent =
      e instanceof SyntaxError || !e.message
        ? "教材JSONの形式が正しくありません"
        : e.message;
  } finally {
    $("file").value = "";
  }
};

$("export").onclick = () => {
  let a = document.createElement("a");
  let url = URL.createObjectURL(
    new Blob([JSON.stringify(snapshot(), null, 2)], {
      type: "application/json",
    }),
  );
  a.href = url;
  a.download =
    "english-backup-" + new Date().toISOString().slice(0, 10) + ".json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

$("restore").onchange = async () => {
  try {
    let b = JSON.parse(await $("restore").files[0].text());

    if (Array.isArray(b)) b = { history: b, cards, session: pending };
    if (!b.cards && Array.isArray(b.history)) b.cards = cards;
    let d = b.data ?? data;
    if (
      (!validData(d) && !(Array.isArray(d) && !d.length)) ||
      !Array.isArray(b.history) ||
      !b.history.every(
        (h) =>
          h &&
          Number.isFinite(Date.parse(h.date)) &&
          [1, 2, 3, 4].includes(h.rating),
      ) ||
      !b.cards ||
      typeof b.cards !== "object" ||
      Array.isArray(b.cards) ||
      !Object.values(b.cards).every(
        (c) =>
          c &&
          c.fsrsCard &&
          Number.isFinite(c.due) &&
          Number.isFinite(Date.parse(c.fsrsCard.due)),
      )
    )
      throw Error();
    if (!confirm("空のアカウントに復元しますか？")) return;
    const next = {
      version: 2,
      data: d,
      history: b.history,
      cards: b.cards,
      settings: b.settings || settings,
      session: b.session || null,
    };
    if (journal.state.revision || journal.state.queue.length) {
      alert("復元は空のアカウント専用です");
      return;
    }
    const restored = normalize(next);
    journal.save(restored, true);
    apply(restored);
  } catch (e) {
    $("status").textContent =
      "復元に失敗しました。ファイル形式や保存容量を確認してください。";
  } finally {
    $("restore").value = "";
  }
};
const nav = document.querySelector("nav");
function page(name) {
  $("explanations").replaceChildren();
  if (name !== "study" && clock.run) clock.end();
  stopAudio();
  for (const s of document.querySelectorAll("section"))
    s.hidden = s.id !== name;
  nav.hidden = ["study", "done"].includes(name);
  for (const b of nav.children)
    b.classList.toggle(
      "active",
      b.dataset.page === (["volume", "lesson"].includes(name) ? "home" : name),
    );
  if (name === "volume") drawVolume();
  if (name === "lesson") drawLesson();
  if (name === "records") {
    for (const button of $("views").children)
      button.setAttribute("aria-pressed", String(button.dataset.view === "trend"));
    for (const button of $("metric").children)
      button.setAttribute("aria-pressed", String(button.value === "due"));
    records();
  }
  if (name === "home" || name === "records") void journal.loadTime();
  if (name === "home") {
    refresh();
    journal.sync();
  }
  if (name === "prefs") journal.sync();
  window.scrollTo(0, 0);
}
for (const b of nav.children) b.onclick = () => page(b.dataset.page);
$("exit").onclick = $("back").onclick = () => page("home");
$("today").onclick = () => page("records");
function entry(parent, title, detail, action, marker) {
  const row = document.createElement("button");
  row.className = "entry";
  if (marker) {
    const icon = document.createElement("span");
    icon.textContent = marker;
    row.append(icon);
  }
  const text = document.createElement("div");
  text.textContent = title;
  const sub = document.createElement("small");
  sub.textContent = detail;
  text.append(sub);
  row.append(text);
  row.onclick = action;
  $(parent).append(row);
}
function summary(qs) {
  const due = qs.filter((q) => cards[id(q)]?.due <= Date.now()).length;
  return qs.length + "問" + (due ? "　復習 " + due + "問" : "");
}
function drawShelf() {
  $("shelf").replaceChildren();
  const groups = new Map();
  for (const q of data) {
    if (!groups.has(book(q))) groups.set(book(q), []);
    groups.get(book(q)).push(q);
  }
  if (!groups.size)
    $("shelf").textContent = "教材を追加すると、単元ごとに練習できます。";
  function volume(title, qs, marker) {
    entry(
      "shelf",
      title || "すべての教材",
      new Set(qs.map((q) => q.unit)).size + "単元　" + summary(qs),
      () => {
        $("material").value = title;
        settings.material = title;
        init();
        page("volume");
      },
      marker,
    );
  }
  let index = 0;
  for (const [title, qs] of groups)
    volume(title, qs, String(++index).padStart(2, "0"));
  if (groups.size > 1) volume("", data, "∞");
}
function drawVolume() {
  const qs = scope();
  $("bookName").textContent = $("material").value || "すべての教材";
  $("bookInfo").textContent = $("unit").length + "単元　" + summary(qs);
  $("chapters").replaceChildren();
  for (const option of $("unit").options) {
    const items = qs.filter((q) => q.unit === option.value);
    entry("chapters", option.value, summary(items), () => {
      $("unit").value = option.value;
      openLesson($("mode").value === "random" ? "random" : "unit");
    });
  }
}
$("showEnglish").onchange = () =>
  $("sentences").classList.toggle("translated", $("showEnglish").checked);
function openLesson(m) {
  $("showEnglish").checked = false;
  $("showEnglish").onchange();
  $("mode").value = m;
  updateMode();
  $("form").onchange();
  page("lesson");
}
function drawLesson() {
  const m = $("mode").value;
  $("toVolume").textContent = "‹ " + ($("material").value || "すべての教材");
  $("lessonName").textContent =
    m === "multi"
      ? "複数単元・ランダム"
      : m === "all"
        ? "全問ランダム"
        : $("unit").value;
  $("examples").hidden = $("singleUnit").hidden;
  $("sentences").replaceChildren();
  if ($("examples").hidden) return;
  const items = scope().filter((q) => q.unit === $("unit").value);
  $("exampleCount").textContent = "問題（" + items.length + "）";
  for (const q of items) entry("sentences", q.ja, q.en, () => editQuestion(q));
}
$("whole").onclick = () => openLesson("all");
$("several").onclick = () => openLesson("multi");
$("toShelf").onclick = () => page("home");
$("toVolume").onclick = () => page("volume");
$("newQuestion").onclick = () => editQuestion();
let editorOrigin = "prefs";
function editQuestion(q) {
  editorOrigin = document.querySelector("#app > section:not([hidden])").id;
  page("library");
  editor();
  $("titleInput").value = editorOrigin === "lesson" ? $("material").value : "";
  if (q) {
    $("edit").value = data.indexOf(q);
    $("edit").onchange();
  } else if (editorOrigin === "lesson") $("unitInput").value = $("unit").value;
  $("closeLib").textContent = editorOrigin === "lesson" ? "‹ 問題一覧" : "戻る";
}

$("import").onclick = $("manage").onclick = () => editQuestion();
$("copy").onclick = () => $("backupOld").click();
$("closeLib").onclick = () => {
  $("status").textContent = "";
  page(editorOrigin);
};
function editor() {
  $("edit").replaceChildren(
    new Option("＋ 新しい問題", ""),
    ...data.map(
      (q, j) => new Option(book(q) + " / " + q.unit + " / " + q.ja, j),
    ),
  );
  $("edit").onchange();
}
$("edit").onchange = () => {
  const q = data[$("edit").value];
  if (q) $("titleInput").value = book(q);
  $("unitInput").value = q?.unit || "";
  $("ja").value = q?.ja || "";
  $("en").value = q?.en || "";
};
function register(batch) {
  const material = $("titleInput").value.trim();
  if (!material) throw Error("教材名を入力してください");
  const items = new Map(data.map((q) => [String(id(q)), q]));
  for (const q of batch) {
    const k = String(id(q)),
      old = items.get(k);
    if (old && book(old) !== material) throw Error("別教材で使用中のIDです");
    items.set(k, { ...q, material, id: old ? id(old) : id(q) });
  }
  data = normalize({ data: [...items.values()] }).data;
  editor();
}
$("put").onclick = () => {
  const prev = data[$("edit").value];
  const q = {
    ...prev,
    id: prev ? id(prev) : crypto.randomUUID(),
    unit: $("unitInput").value.trim(),
    ja: $("ja").value.trim(),
    en: $("en").value.trim(),
  };
  if (!q.unit || !q.ja || !q.en) return alert("各項目を入力してください");
  try {
    register([q]);
    init();
    save();
    $("status").textContent = "問題を保存しました";
  } catch (e) {
    alert(e.message);
  }
};
function begin(m) {
  if (m === "due" && !dueCount()) return refresh();
  if (
    pending &&
    !confirm("途中の練習を終了して新しく開始しますか？ 回答履歴は残ります。")
  )
    return;
  load(m);
}
$("review").onclick = () => begin("due");
$("begin").onclick = $("again").onclick = () => begin($("mode").value);
$("form").onchange = (e) => {
  if (e?.target === $("material")) {
    settings.material = $("material").value;
    init();
  }
  Object.assign(settings, {
    mode: $("mode").value,
    unit: $("unit").value,
    units: selectedUnits(),
  });
  save();
  refresh();
};
const dueCount = () =>
  data.filter((q) => cards[id(q)]?.due <= Date.now()).length;
function stamp(t) {
  return Math.floor((new Date(t).getTime() + 9 * 3600000) / day) * day;
}
function rate(rows) {
  return rows.length
    ? Math.round((100 * rows.filter((h) => h.rating >= 3).length) / rows.length)
    : null;
}
function median(rows) {
  const a = rows
    .map((h) => h.seconds)
    .filter((x) => Number.isFinite(x) && x >= 0)
    .sort((a, b) => a - b);
  const k = a.length >> 1;
  return a.length ? Math.round((a[k] + a[(a.length - 1) >> 1]) * 5) / 10 : null;
}
const fmt = (x, u) => (x == null ? "—" : x + u);
function refresh() {
  const n = dueCount();
  $("count").textContent = n;
  $("review").hidden = !n;
  $("empty").textContent = n
    ? ""
    : data.length
      ? "今は復習する問題がありません"
      : "まずは教材を追加してください";
  $("form").hidden = !data.length;
  if (!$("home").hidden) drawShelf();
  if (!$("volume").hidden) drawVolume();
  if (!$("lesson").hidden) drawLesson();
  $("size").textContent =
    "教材 " + new Set(data.map(book)).size + "件 ・ " + data.length + "問";
  $("begin").disabled =
    ($("mode").value === "due" && !n) ||
    ($("mode").value === "multi" && !selectedUnits().length);
  $("resume").hidden = !pending;
  if (pending) {
    const keys = new Set(data.map(id));
    $("resume").disabled = !pending.ids.every((k) => keys.has(k));
    $("detail").textContent =
      $("mode").options[modes.indexOf(pending.mode)]?.text +
      "　" +
      pending.i +
      " / " +
      pending.ids.length +
      "問 回答済み" +
      ($("resume").disabled ? "（元の教材が必要です）" : "");
  }
  const today = history.filter((h) => stamp(h.date) === stamp(Date.now()));
  $("today").innerHTML =
    `<div class=row>学習時間<b class="studyTime" style="color:#12543e">${journal.timeLabel()}</b></div><div class=row><b>` +
    today.length +
    "問</b>すらすら・即答 " +
    fmt(rate(today), "%") +
    "　›</div>";
}
function breakdown(rows) {
  return labels
    .map(
      (l, j) =>
        "<div class=row>" +
        l +
        "<span>" +
        rows.filter((h) => h.rating === j + 1).length +
        "問</span></div>",
    )
    .join("");
}
function nextUnitTarget() {
  if (!["unit", "random"].includes(mode) || !queue.length) return null;
  const books = new Set(queue.map(book));
  const material = books.size === 1 ? book(queue[0]) : "";
  const units = [...new Set(data
    .filter((q) => !material || book(q) === material)
    .map((q) => q.unit))];
  const current = units.indexOf(queue[0].unit);
  if (current < 0 || current + 1 >= units.length) return null;
  return { material, unit: units[current + 1] };
}
function finish() {
  const rows = history.slice(-i);
  $("result").innerHTML =
    "<article class=hero>今回の回答<strong>" +
    rows.length +
    "</strong>学習時間　" +
    Math.floor(elapsed / 60000) +
    "分" +
    Math.floor((elapsed / 1000) % 60) +
    "秒</article><article>すらすら・即答率　" +
    fmt(rate(rows), "%") +
    "<p>回答時間の中央値　" +
    fmt(median(rows), "秒") +
    "</p>" +
    breakdown(rows) +
    "</article>";
  $("again").textContent = ["unit", "random"].includes(mode)
    ? "同じ単元をもう一度"
    : "次の練習を始める";
  const next = nextUnitTarget();
  $("nextUnit").hidden = !next;
  $("nextUnit").textContent = next
    ? "次の単元へ： " + next.unit + "　→"
    : "次の単元へ";
  $("nextUnit").onclick = next ? () => {
    Object.assign(settings, next, { mode });
    init();
    begin(mode);
  } : null;
  $("again").onclick = () => {
    if (mode === "due" && !dueCount()) {
      $("mode").value = "unit";
      updateMode();
      page("home");
      $("import").focus();
    } else if (mode === "due") begin(mode);
    else {
      queue = mode === "unit" ? queue : shuffle(queue);
      i = elapsed = 0;
      checkpoint();
      show();
    }
  };
  page("done");
}
function plot(
  title,
  days,
  values,
  limit,
  target = $("graphs"),
  format = String,
) {
  const box = document.createElement("article");
  const max = limit || values.reduce((a, b) => Math.max(a, b ?? 0), 1);
  box.innerHTML = "<b>" + title + "</b><div class=plot></div>";
  const root = box.lastChild;
  days.forEach((t, j) => {
    const d = new Date(t),
      v = values[j],
      col = document.createElement("div");
    col.innerHTML =
      (v == null ? "—" : format(v)) +
      '<i style="height:' +
      (65 * (v ?? 0)) / max +
      'px"></i>' +
      (d.getUTCMonth() + 1) +
      "/" +
      d.getUTCDate();
    root.append(col);
  });
  target.append(box);
  root.scrollLeft = root.scrollWidth;
}
async function dailyPlot(days, count) {
  const slot = document.createElement("div");
  slot.id = "dailyTime";
  slot.textContent = "日別学習時間を読み込んでいます…";
  $("graphs").prepend(slot);
  try {
    const totals = await journal.dailyTime(count);
    if (!slot.isConnected) return;
    const dates = [...days];
    if (!count) {
      const first = Math.min(dates[0], ...totals.keys());
      for (let t = dates[0] - day; t >= first; t -= day) dates.unshift(t);
    }
    slot.replaceChildren();
    plot(
      "日別学習時間（分：秒）",
      dates,
      dates.map((t) => totals.get(t)),
      undefined,
      slot,
      (ms) => {
        const seconds = Math.floor(ms / 1000);
        return seconds
          ? Math.floor(seconds / 60) +
              ":" +
              String(seconds % 60).padStart(2, "0")
          : "<1秒";
      },
    );
  } catch {
    slot.textContent = "日別学習時間を取得できませんでした。";
    const retry = document.createElement("button");
    retry.textContent = "再試行";
    retry.onclick = records;
    slot.append(retry);
  }
}
function reviewLists(days, gains, stats) {
  const questions = new Map(data.map((q) => [id(q), q]));
  function add(parent, tag, text) {
    const el = document.createElement(tag);
    if (text) el.textContent = text;
    parent.append(el);
    return el;
  }
  function card(title, note, key) {
    const box = add($("graphs"), "article");
    box.className = "reflection";
    box.id = key;
    add(box, "b", title);
    add(box, "small", note);
    return box;
  }
  function question(parent, q, label) {
    const row = add(parent, "details");
    const title = add(row, "summary", label);
    add(title, "span", q.ja);
    add(row, "small", book(q) + " ・ " + q.unit);
    add(row, "div", q.en).lang = "en";
  }
  const progress = card(
    "できるようになった問題",
    "前回の×・△から○・◎に変わった問題を、同じ日は1問につき1回数えます。",
    "gains",
  );
  for (const t of [...days].reverse()) {
    const changes = gains.get(t);
    if (!changes) continue;
    const group = add(progress, "details");
    const d = new Date(t);
    add(
      group,
      "summary",
      d.getUTCFullYear() +
        "/" +
        (d.getUTCMonth() + 1) +
        "/" +
        d.getUTCDate() +
        "　" +
        changes.size +
        "問",
    );
    for (const [k, { before, after }] of changes) {
      question(
        group,
        questions.get(k) || after,
        labels[before.rating - 1][0] + " → " + labels[after.rating - 1][0],
      );
    }
  }
  if (!progress.querySelector("details"))
    add(progress, "p", "この期間に該当する問題はありません。");
  const weak = [...stats.values()]
    .filter((s) => s.misses && questions.has(s.key))
    .sort(
      (a, b) => b.misses / b.total - a.misses / a.total || b.misses - a.misses,
    );
  const box = card(
    "苦手な問題　" + weak.length + "問",
    "全期間の回答で×・△の割合が高い順です。同率なら×・△の回数が多い順です。",
    "weak",
  );
  if (!weak.length) {
    add(box, "p", "×・△の記録はありません。");
    return;
  }
  const list = add(box, "details");
  add(list, "summary", "苦手な問題を確認する");
  let shown = 0;
  const more = add(box, "button", "さらに表示");
  function appendBatch() {
    more.remove();
    for (const s of weak.slice(shown, shown + 20)) {
      question(
        list,
        questions.get(s.key),
        Math.round((1000 * s.misses) / s.total) / 10 +
          "%（" +
          s.misses +
          "/" +
          s.total +
          "回）　最新 " +
          labels[s.last.rating - 1][0],
      );
      shown++;
    }
    if (shown < weak.length) list.append(more);
  }
  more.onclick = appendBatch;
  appendBatch();
}
let dueDetailsOpen = false;
let dueOpenHours = new Set();
let dueScheduleKey = "";
function todayDue(now) {
  const today = stamp(now);
  let ready = 0;
  const later = [];
  for (const q of data) {
    const due = cards[id(q)]?.due;
    if (!Number.isFinite(due)) continue;
    if (due <= now) ready++;
    else if (stamp(due) === today) later.push(due);
  }
  later.sort((a, b) => a - b);
  return { ready, later };
}
function dueTime(due) {
  return new Date(due + 9 * 3600000).toISOString().slice(11, 16);
}
function rememberDueDetails() {
  const details = $("dueTodayDetails");
  if (!details) return;
  dueDetailsOpen = details.open;
  dueOpenHours = new Set(
    [...details.querySelectorAll("details[open][data-due-hour]")]
      .map((el) => el.dataset.dueHour),
  );
}
function renderDueToday(now) {
  const { ready, later } = todayDue(now);
  dueScheduleKey = stamp(now) + ":" + ready;
  const hours = new Map();
  for (const due of later) {
    const time = dueTime(due);
    const hour = time.slice(0, 2);
    if (!hours.has(hour)) hours.set(hour, new Map());
    const minutes = hours.get(hour);
    minutes.set(time, (minutes.get(time) || 0) + 1);
  }
  const box = document.createElement("article");
  box.id = "dueToday";
  box.className = "due-today";
  box.innerHTML = `<b>今日の復習予定 <span class="due-total">${ready + later.length}問</span></b>
    <div class="due-today-stats">
      <div class="due-ready">今すぐ復習できる<b>${ready}<span>問</span></b></div>
      <div>今日これから期限<b>${later.length}<span>問</span></b></div>
    </div>`;
  if (later.length) {
    const next = document.createElement("div");
    next.className = "due-next";
    next.textContent = "次の期限 " + dueTime(later[0]);
    box.append(next);
    const wrap = document.createElement("div");
    const details = document.createElement("details");
    details.id = "dueTodayDetails";
    details.open = dueDetailsOpen;
    details.innerHTML = '<summary>期限時刻の内訳</summary><small>日本時間・分単位</small>';
    for (const [hour, minutes] of hours) {
      const count = [...minutes.values()].reduce((a, b) => a + b, 0);
      if (minutes.size === 1) {
        const [time] = minutes.keys();
        const row = document.createElement("div");
        row.className = "due-hour-single";
        row.innerHTML = `<span>${time}</span><b>${count}問</b>`;
        details.append(row);
      } else {
        const group = document.createElement("details");
        group.className = "due-hour";
        group.dataset.dueHour = hour;
        group.open = dueOpenHours.has(hour);
        const times = [...minutes.keys()];
        group.innerHTML = `<summary>${hour}時台 <small>${times[0]}–${times[times.length - 1]}</small><b>${count}問</b></summary>`;
        for (const [time, n] of minutes) {
          const row = document.createElement("div");
          row.className = "due-minute";
          row.innerHTML = `<span>${time}</span><b>${n}問</b>`;
          group.append(row);
        }
        details.append(group);
      }
    }
    wrap.append(details);
    box.append(wrap);
  } else {
    const note = document.createElement("small");
    note.textContent = "今日これから期限になる問題はありません。";
    box.append(note);
  }
  $("graphs").append(box);
}
function refreshDueSchedule() {
  if (document.hidden || $("records").hidden || !$("dueToday")) return;
  const now = Date.now();
  const { ready } = todayDue(now);
  if (dueScheduleKey !== stamp(now) + ":" + ready) records();
}
function records() {
  const now = Date.now(),
    today = stamp(now),
    groups = new Map(),
    latest = new Map(),
    lookup = new Map();
  for (const q of data) {
    const k = JSON.stringify([q.unit, q.ja]);
    lookup.set(k, lookup.has(k) ? null : id(q));
  }
  const gains = new Map(),
    stats = new Map();
  for (const h of [...history].sort(
    (a, b) => Date.parse(a.date) - Date.parse(b.date),
  )) {
    const t = stamp(h.date);
    if (!groups.has(t)) groups.set(t, []);
    groups.get(t).push(h);
    const k = h.id ?? lookup.get(JSON.stringify([h.unit, h.ja]));
    if (k == null) continue;
    const before = latest.get(k);
    if (before?.rating <= 2 && h.rating >= 3) {
      if (!gains.has(t)) gains.set(t, new Map());
      gains.get(t).set(k, { before, after: h });
    }
    const stat = stats.get(k) || { key: k, misses: 0, total: 0 };
    stat.total++;
    if (h.rating <= 2) stat.misses++;
    stat.last = h;
    stats.set(k, stat);
    latest.set(k, h);
  }
  const learned = data.filter(
    (q) => latest.has(id(q)) || Object.hasOwn(cards, id(q)),
  ).length;
  const answers = groups.get(today) || [];
  $("summary").innerHTML = `<article>
    <b>今日の学習</b>
    <div class="todayStats">
      <div>学習時間<b class="studyTime">${journal.timeLabel()}</b></div>
      <div>回答数<b>${answers.length}回</b></div>
      <div>すらすら・即答<b>${fmt(rate(answers), "%")}</b></div>
    </div></article>`;
  const view = $("views").querySelector('[aria-pressed="true"]').dataset.view;
  const metric = selectedFilter("metric");
  rememberDueDetails();
  $("graphs").replaceChildren();
  $("filters").hidden = view === "units";
  $("metric").hidden = view !== "trend";
  $("period").hidden = view === "trend" && metric === "due";
  if (view !== "units") {
    const count =
      +selectedFilter("period") ||
      1 + (today - Math.min(today, ...groups.keys())) / day;
    const days = Array.from(
      { length: count },
      (_, j) => today - (count - j - 1) * day,
    );
    if (view === "questions") {
      reviewLists(days, gains, stats);
      return;
    }
    const series = days.map((t) => groups.get(t) || []);
    if (metric === "time") void dailyPlot(days, +selectedFilter("period"));
    if (metric === "answers")
      plot(
        "日別回答数（回）",
        days,
        series.map((a) => a.length),
      );
    if (metric === "rate")
      plot("すらすら・即答率（%）", days, series.map(rate), 100);
    if (metric === "speed")
      plot("回答時間の中央値（秒）", days, series.map(median));
    if (metric === "due") {
      renderDueToday(now);
      const future = Array.from({ length: 7 }, (_, j) => today + j * day);
      plot(
        "今後7日間の復習予定（問）",
        future,
        future.map(
          (t) =>
            data.filter((q) => Math.max(today, stamp(cards[id(q)]?.due)) === t)
              .length,
        ),
      );
    }
    const note = document.createElement("small");
    note.textContent =
      metric === "due"
        ? "今すぐ復習できる件数には、期限を過ぎた問題も含みます。"
        : "全期間の累計回答数　" + history.length + "回";
    $("graphs").append(note);
    return;
  }
  $("graphs").innerHTML =
    `<p>学習済み ${learned}問　未学習 ${data.length - learned}問</p>
  <small>各単元の評価済み問題数と、最新評価でのすらすら・即答率です。</small>`;
  for (const name of new Set(data.map(book))) {
    const list = data.filter((q) => book(q) === name);
    const heading = document.createElement("h2");
    heading.textContent =
      name +
      "　" +
      list.filter((q) => latest.has(id(q)) || Object.hasOwn(cards, id(q)))
        .length +
      "/" +
      list.length +
      "問";
    $("graphs").append(heading);
    for (const u of new Set(list.map((q) => q.unit))) {
      const qs = list.filter((q) => q.unit === u),
        rows = qs.map((q) => latest.get(id(q))).filter(Boolean);
      const el = document.createElement("article");
      el.innerHTML =
        "<details><summary></summary>" + breakdown(rows) + "</details>";
      el.querySelector("summary").textContent =
        u +
        "　" +
        rows.length +
        "/" +
        qs.length +
        "問　" +
        fmt(rate(rows), "%");
      $("graphs").append(el);
    }
  }
}
function selectedFilter(group) {
  return $(group).querySelector('[aria-pressed="true"]').value;
}
for (const group of [$("views"), $("metric"), $("period")]) {
  for (const button of group.children) {
    button.onclick = () => {
      if (button.getAttribute("aria-pressed") === "true") return;
      for (const item of group.children)
        item.setAttribute("aria-pressed", String(item === button));
      records();
    };
  }
}
let timer;
new MutationObserver(() => {
  clearTimeout(timer);
  if ($("status").textContent)
    timer = setTimeout(() => ($("status").textContent = ""), 5000);
}).observe($("status"), { childList: true });
setInterval(() => {
  if (!$("home").hidden) refresh();
  else refreshDueSchedule();
}, 15000);
init();
page("home");
if (
  localStorage.getItem("english-practice-v1") &&
  !journal.state.revision &&
  !journal.state.queue.length
)
  page("prefs");

function refreshTime() {
  refreshDueSchedule();
  if (!document.hidden && (!$("home").hidden || !$("records").hidden))
    void journal.loadTime();
}
setInterval(refreshTime, 60000);
document.addEventListener("visibilitychange", refreshTime);
window.addEventListener("online", refreshTime);
