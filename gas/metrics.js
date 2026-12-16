// Pure V8: shared by Apps Script, the initial load and tests. Never uses local timezone.
function buildReport(source) {
  if (source.v !== 1 || !Number.isFinite(source.now)) throw Error("schema");
  const DAY = 86400000,
    J = 9 * 3600000;
  const date = (t) => new Date(t + J).toISOString().slice(0, 10);
  const stamp = (t) =>
    new Date(t + J).toISOString().slice(0, 19).replace("T", " ");
  const midnight = (t) => Math.floor((t + J) / DAY) * DAY - J;
  const monday = (t) =>
    midnight(t) - ((new Date(t + J).getUTCDay() + 6) % 7) * DAY;
  const round = (n) => Math.round(n * 1000) / 1000;
  const med = (a) => {
    a = a.filter(Number.isFinite).sort((a, b) => a - b);
    const i = a.length >> 1;
    return a.length ? round((a[i] + a[(a.length - 1) >> 1]) / 2) : "";
  };
  const rate = (a) =>
    a.length ? round((100 * a.filter((h) => h.r >= 3).length) / a.length) : "";
  const counts = (a) => [a.length, med(a.map((h) => h.s)), rate(a)];
  const daily = new Map(),
    weekly = new Map(),
    questions = new Map(),
    units = new Map(),
    previous = new Map(),
    runs = new Map();
  const group = (map, k) => {
    if (!map.has(k)) map.set(k, { rows: [], ms: 0 });
    return map.get(k);
  };
  const groups = (t) => [group(daily, midnight(t)), group(weekly, monday(t))];
  for (const [k, m, u, pos, due] of source.q) {
    const q = { k, m, u, pos, due, rows: [] };
    if (questions.has(k)) throw Error("duplicate");
    questions.set(k, q);
    const key = JSON.stringify([m, u]);
    if (!units.has(key)) units.set(key, []);
    units.get(key).push(q);
  }
  let last = -Infinity;
  for (const [k, t, r, s, v, due] of source.h) {
    if (t < last || !Number.isFinite(t) || ![1, 2, 3, 4].includes(r))
      throw Error("history");
    last = t;
    const q = questions.get(k),
      prev = k ? previous.get(k) : null;
    const h = {
      k,
      t,
      r,
      s: Number.isFinite(s) && s >= 0 ? s : null,
      v,
      due: Date.parse(due),
      prev,
      q,
      gap: prev ? (t - prev.t) / DAY : null,
    };
    if (k) previous.set(k, h);
    if (q) q.rows.push(h);
    for (const g of groups(t)) g.rows.push(h);
  }
  // Ordered half-open intervals: union first, split at JST midnight second.
  let through = 0;
  for (const [a, b, kind, id] of source.t
    .slice()
    .sort((x, y) => x[0] - y[0] || x[1] - y[1])) {
    if (!runs.has(id)) runs.set(id, {});
    const run = runs.get(id);
    if (kind === "start") run.start = a;
    if (kind === "end") run.end = b;
    if (kind !== "answer" && kind !== "review") continue;
    if (!(b >= a && b - a <= 60000)) throw Error("interval");
    let x = Math.max(a, through);
    through = Math.max(through, b);
    while (x < b) {
      const y = Math.min(b, midnight(x) + DAY);
      for (const g of groups(x)) g.ms += y - x;
      x = y;
    }
  }
  const details = (q) => {
    const a = q.rows,
      f = a[0],
      l = a[a.length - 1],
      delayed = a.filter((h) => h.gap >= 7);
    return [
      q.m,
      q.u,
      q.pos,
      q.k,
      ...counts(a),
      l ? l.r : "",
      l ? stamp(l.t) : "",
      a.length > 1 && f.s != null && l.s != null && !!l.v === !!f.v
        ? round(f.s - l.s)
        : "",
      a.length > 1 ? l.r - f.r : "",
      delayed.length,
      rate(delayed),
      q.due ? stamp(q.due) : "",
      a
        .slice(-10)
        .map((h) => h.r)
        .join("→"),
      a.filter((h) => h.r <= 2).length,
    ];
  };
  const qr = [
    [
      "教材",
      "単元",
      "順番",
      "問題キー",
      "回答回",
      "中央値秒",
      "流暢%",
      "最新評価",
      "最終回答 JST",
      "初回比短縮秒",
      "初回比評価差",
      "7日後回",
      "7日後流暢%",
      "次回 JST",
      "直近10評価",
      "苦戦回",
    ],
  ];
  for (const q of questions.values()) qr.push(details(q));
  const ur = [
    [
      "教材",
      "単元",
      "総問題",
      "学習済",
      "最新流暢%",
      "回答回",
      "中央値秒",
      "流暢%",
      "最新苦戦問",
      "7日後回",
      "7日後流暢%",
      "期限到来問",
    ],
  ];
  for (const list of units.values()) {
    const rows = list.flatMap((q) => q.rows),
      latest = list
        .filter((q) => q.rows.length)
        .map((q) => q.rows[q.rows.length - 1]),
      delayed = rows.filter((h) => h.gap >= 7);
    ur.push([
      list[0].m,
      list[0].u,
      list.length,
      latest.length,
      rate(latest),
      ...counts(rows),
      latest.filter((h) => h.r <= 2).length,
      delayed.length,
      rate(delayed),
      list.filter((q) => q.due && q.due <= source.now).length,
    ]);
  }
  const trends = [
    [
      "粒度",
      "開始日 JST",
      "教材",
      "単元",
      "累計学習問",
      "最新流暢%",
      "期内回答回",
      "期内中央値秒",
      "期内流暢%",
      "比較問",
      "短縮秒",
      "評価差",
      "問題別（順番:秒/評価）",
    ],
  ];
  const periods = (map, len) => {
    const table = [
      [
        "開始日 JST",
        "有効分",
        "累計有効分",
        "回答回",
        "問題数",
        "初回回",
        "初回秒",
        "初回流暢%",
        "復習回",
        "復習秒",
        "復習流暢%",
        "比較問",
        "短縮秒",
        "評価差",
        "24h以降回",
        "24h以降流暢%",
        "7日以降回",
        "7日以降流暢%",
        "7日以降評価",
        "未分類回",
        "旧計測回",
        "最終回答 JST",
        "教材・単元",
        "期首予定問",
        "期末未消化問",
        "比較秒の問数",
        "計測状態",
      ],
    ];
    let total = 0;
    const state = new Map();
    for (const [t, g] of [...map].sort((a, b) => a[0] - b[0])) {
      const rows = g.rows,
        fresh = rows.filter((h) => h.k && !h.prev),
        again = rows.filter((h) => h.prev);
      const scheduled = [...state.values()].filter(
        (h) => h.due >= t && h.due < t + len,
      ).length;
      const pairs = new Map(),
        base = new Map(state);
      for (const h of rows)
        if (h.k) {
          state.set(h.k, h);
          if (base.has(h.k)) pairs.set(h.k, h);
        }
      const lag = again.filter((h) => h.gap >= 1),
        week = again.filter((h) => h.gap >= 7);
      const matched = [...pairs.values()],
        timed = matched.filter(
          (h) =>
            h.s != null &&
            base.get(h.k).s != null &&
            !!h.v === !!base.get(h.k).v,
        );
      const touched = new Map();
      for (const h of rows) {
        if (!h.q) continue;
        const k = JSON.stringify([h.q.m, h.q.u]);
        if (!touched.has(k)) touched.set(k, []);
        touched.get(k).push(h);
      }
      for (const [k, subset] of touched) {
        const qs = units.get(k),
          latest = qs.map((q) => state.get(q.k)).filter(Boolean);
        const both = qs.map((q) => pairs.get(q.k)).filter(Boolean);
        const speed = both.filter(
          (h) =>
            h.s != null &&
            base.get(h.k).s != null &&
            !!h.v === !!base.get(h.k).v,
        );
        const active = new Set(subset.map((h) => h.k));
        const detail = latest
          .filter((h) => active.has(h.k))
          .map((h) => h.q.pos + ":" + (h.s ?? "—") + "/" + h.r)
          .join("  ");
        trends.push([
          len === DAY ? "日" : "週",
          date(t),
          qs[0].m,
          qs[0].u,
          latest.length,
          rate(latest),
          ...counts(subset),
          both.length,
          med(speed.map((h) => base.get(h.k).s - h.s)),
          med(both.map((h) => h.r - base.get(h.k).r)),
          detail,
        ]);
      }
      const old = rows.filter((h) => !h.v).length;
      total += g.ms;
      const due = [...state.values()].filter(
        (h) => h.due < Math.min(t + len, source.now + 1),
      ).length;
      const end = rows[rows.length - 1];
      const complete = [...state.values()].every((h) => Number.isFinite(h.due));
      table.push([
        date(t),
        g.ms ? round(g.ms / 60000) : "",
        total ? round(total / 60000) : "",
        rows.length,
        new Set(rows.filter((h) => h.k).map((h) => h.k)).size,
        ...counts(fresh),
        ...counts(again),
        matched.length,
        med(timed.map((h) => base.get(h.k).s - h.s)),
        med(matched.map((h) => h.r - base.get(h.k).r)),
        lag.length,
        rate(lag),
        week.length,
        rate(week),
        med(week.map((h) => h.r)),
        rows.length - fresh.length - again.length,
        old,
        end ? stamp(end.t) : "",
        [
          ...new Set(rows.filter((h) => h.q).map((h) => h.q.m + " / " + h.q.u)),
        ].join("、"),
        base.size && [...base.values()].every((h) => Number.isFinite(h.due))
          ? scheduled
          : "",
        complete && state.size ? due : "",
        timed.length,
        g.ms ? (old ? "一部旧計測" : "有効区間のみ") : "未計測",
      ]);
    }
    return table;
  };
  const dueRows = [["日付 JST", "復習予定問", "未消化問", "基準"]];
  const today = midnight(source.now),
    cards = source.q.map((q) => q[4]).filter(Number.isFinite);
  for (let i = 0; i < 7; i++) {
    const t = today + i * DAY;
    dueRows.push([
      date(t),
      cards.filter((v) => v >= t && v < t + DAY).length,
      i ? "" : cards.filter((v) => v <= source.now).length,
      i ? "現在カードから算出" : "未消化は期限超過を含む",
    ]);
  }
  return [
    periods(daily, DAY),
    periods(weekly, 7 * DAY),
    ur,
    qr,
    dueRows,
    trends,
  ];
}
