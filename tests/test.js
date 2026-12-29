import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { chromium } from "playwright";
import { normalize, key } from "../sync.js";
const db = new PGlite();
const [a, b, c] = Array.from({ length: 3 }, () => crypto.randomUUID());
const query = async (sql, ...params) => (await db.query(sql, params)).rows;
const login = (uid) =>
  query("select set_config('request.jwt.claim.sub',$1,false)", uid);
const read = async (known = -1) =>
  (await query("select practice_read($1) as result", known))[0].result;
const commit = async (expected, operation_id, patch) =>
  (
    await query(
      "select practice_commit($1,$2,$3::jsonb) as result",
      expected,
      operation_id,
      JSON.stringify(patch),
    )
  )[0].result;
const legacy = {
  data: [1, 2, 3].map((id) => ({
    id: "test" + id,
    ja: "架空" + id,
    en: id === 2 ? "Example 2: Please lend me your pen." : "Example " + id,
    unit: "U",
  })),
  history: [
    {
      unit: "U",
      ja: "架空1",
      date: new Date().toISOString(),
      rating: 3,
      seconds: 2,
    },
  ],
  settings: { accent: "en-GB", auto: false },
  session: { mode: "all", ids: ["test1", "test2", "test3"], i: 1 },
  cards: { test1: { due: 1, fsrsCard: { due: "2026-01-01T00:00:00Z" } } },
};
await db.exec(`create role anon; create role authenticated; create schema auth; create table auth.users(id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$ select current_setting('request.jwt.claim.sub',true)::uuid $$;
grant usage on schema auth to authenticated;
insert into auth.users values('${a}'),('${b}'),('${c}');`);
await db.exec(
  await readFile("supabase/migrations/202612160001_practice.sql", "utf8"),
);
await db.exec(
  await readFile(
    "supabase/migrations/20261216020336_harden_practice.sql",
    "utf8",
  ),
);
await db.exec(
  await readFile(
    "supabase/migrations/20261216042343_activity_reports.sql",
    "utf8",
  ),
);
await db.exec(
  `insert into user_settings(user_id) values('${a}'),('${b}');set role anon;`,
);
await assert.rejects(read(), { code: "42501" });
await assert.rejects(query("select * from questions"), { code: "42501" });
await assert.rejects(commit(0, a, {}), { code: "42501" });
await db.exec("set role authenticated");
await login(c);
await assert.rejects(read(), { code: "P0002" });
await assert.rejects(commit(0, a, {}), { code: "P0002" });
await login(a);
const first = normalize(legacy);
assert.equal(await commit(0, a, first), 1);
assert.equal(await commit(0, a, first), 1);
assert.deepEqual((await read()).snapshot, first);
const patch = {
  settings: {},
  session: null,
  cards: first.cards,
  history: [{ ...first.history[0], answerId: crypto.randomUUID() }],
};
assert.equal(await commit(1, b, patch), 2);
await assert.rejects(commit(1, c, patch), { code: "PT409" });
await assert.rejects(commit(2, c, patch), { code: "23505" });
await assert.rejects(
  commit(2, c, {
    ...patch,
    cards: { test1: { due: 2 } },
    history: [{ ...patch.history[0], answerId: crypto.randomUUID() }],
  }),
  { code: "23514" },
);
assert.equal((await read()).snapshot.history.length, 2);
await assert.rejects(query("delete from review_logs"), { code: "42501" });
const activity = JSON.stringify([
  { id: a, run: b, kind: "review", a: 100, b: 800 },
]);
for (let j = 0; j < 2; j++)
  await query("select record_activity($1::jsonb)", activity);
assert.equal((await query("select * from practice_activity")).length, 1);
await query(
  "select set_report_access(encode(sha256(convert_to(repeat('x',64),'UTF8')),'hex'))",
);
await db.exec("set role anon");
await assert.rejects(query("select practice_report()"), { code: "42501" });
await query(
  "select set_config('request.headers',$1,false)",
  JSON.stringify({ "x-report-key": "x".repeat(64) }),
);
const report = (await query("select practice_report() as data"))[0].data;
assert.equal(report.t.length, 1);
assert.equal(report.h.length, 2);
assert(!JSON.stringify(report).includes("架空"));
await db.exec("set role authenticated");
await login(b);
assert.equal((await query("select * from practice_activity")).length, 0);

for (const t of [
  "materials",
  "units",
  "questions",
  "review_logs",
  "fsrs_cards",
  "study_sessions",
  "sync_receipts",
  "user_settings",
]) {
  assert.deepEqual(
    await query("select * from " + t + " where user_id=$1", a),
    [],
  );
}
assert.equal((await read()).snapshot.history.length, 0);
console.log(
  "PASS PostgreSQL: migration, replay, stale revision, duplicate UUID, rollback, RLS, grants",
);
const server = createServer(async (req, res) => {
  const file = req.url === "/" ? "index.html" : req.url.slice(1).split("?")[0];
  if (
    ![
      "index.html",
      "style.css",
      "vendor.js",
      "app.js",
      "cloud.js",
      "config.js",
      "sync.js",
      "sw.js",
      "activity.js",
    ].includes(file)
  )
    return res.writeHead(404).end();
  res.setHeader(
    "content-type",
    file.endsWith("js")
      ? "text/javascript"
      : file.endsWith("css")
        ? "text/css"
        : "text/html",
  );
  res.end(
    file === "config.js"
      ? 'export const url=location.origin,publishableKey="sb_publishable_test"'
      : await readFile(file),
  );
}).listen(0, "127.0.0.1");
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
});
try {
  const base = "http://127.0.0.1:" + server.address().port;
  async function device(seed) {
    const p = await browser.newPage({ viewport: { width: 390, height: 844 } });
    p.setDefaultTimeout(6000);
    p.on("pageerror", (e) => console.error(e.message));
    p.on("dialog", (d) => d.accept());
    await p.route("**/rest/v1/question_explanations*", (r) => {
      const params = new URL(r.request().url()).searchParams;
      assert.equal(params.get("user_id"), "eq." + b);
      if (params.get("qid") !== "eq.test2")
        return seed ? r.abort() : r.fulfill({ json: [] });
      return r.fulfill({
        json: [
          {
            question_text: "<b>質問</b>",
            explanation: "理由",
            alternatives: ["A", "B"],
          },
          { question_text: "質問2", explanation: "理由2", alternatives: "C" },
        ],
      });
    });
    await p.route("**/auth/v1/**", (r) =>
      r.fulfill({
        json: r.request().url().endsWith("/user")
          ? { id: b, email: "test@example.invalid" }
          : {
              access_token: "fake",
              refresh_token: "fake",
              expires_in: 3600,
              token_type: "bearer",
              user: { id: b, email: "test@example.invalid" },
            },
      }),
    );
    await p.route("**/rest/v1/rpc/*", async (r) => {
      if (r.request().url().endsWith("/record_activity")) {
        await query(
          "select record_activity($1::jsonb)",
          JSON.stringify(r.request().postDataJSON().events),
        );
        await r.fulfill({ status: 204 });
        return;
      }
      const { known, expected, operation_id, patch } = r
        .request()
        .postDataJSON();
      try {
        await r.fulfill({
          json:
            known !== undefined
              ? await read(known)
              : await commit(expected, operation_id, patch),
        });
      } catch (e) {
        await r.fulfill({
          status: 409,
          json: { code: e.code, message: e.message },
        });
      }
    });
    await p.route("**/rest/v1/practice_activity*", (r) => {
      const a =
        Math.floor((Date.now() + 32400000) / 86400000) * 86400000 - 32400000;
      return r.fulfill({
        json: [
          { kind: "answer", a: a - 45000, b: a + 5000 },
          { kind: "answer", a, b: a + 40000 },
          { kind: "review", a: a + 30000, b: a + 75000 },
        ],
      });
    });
    await p.goto(base);
    if (seed)
      await p.evaluate(
        ([k, v]) => localStorage.setItem(k, JSON.stringify(v)),
        [key, legacy],
      );
    await p.fill("#email", "test@example.invalid");
    await p.fill("#password", "mock-pass");
    await p.click("#login button");
    await p.waitForSelector("#app");
    return p;
  }
  Object.assign(legacy.history[0], {
    ja: "架空2",
    rating: 1,
    date: new Date(Date.now() - 10 * 86400000).toISOString(),
  });
  const p = await device(true);
  const downloaded = p.waitForEvent("download");
  await p.click("#copy");
  assert.deepEqual(
    JSON.parse(await readFile(await (await downloaded).path())),
    legacy,
  );
  await p.click("#migrate");
  await p.waitForSelector("#verified:not(:empty)");
  assert.equal((await read()).snapshot.history.length, 1);
  assert.deepEqual(
    await p.evaluate((k) => JSON.parse(localStorage[k]), key),
    legacy,
  );
  await p.click("[data-page=home]");
  await p.waitForFunction(
    () =>
      document.querySelector("#today .studyTime")?.textContent === "1分15秒",
  );
  await p.click("#today");
  assert.match(await p.innerText("#summary"), /1分15秒/);
  await p.waitForSelector("#dailyTime .plot");
  const bars = p.locator("#dailyTime .plot div");
  assert.equal(await bars.count(), 7);
  assert.deepEqual(
    await bars
      .locator("i")
      .evaluateAll((items) =>
        items.map((bar) => bar.getBoundingClientRect().height),
      ),
    [0, 0, 0, 0, 0, 39, 65],
  );
  assert.match(await bars.nth(5).textContent(), /^0:45/);
  assert.match(await bars.last().textContent(), /^1:15/);
  await p.click('#period button[value="30"]');
  await p.waitForSelector("#dailyTime .plot div:nth-child(30)");
  await p.click("[data-page=home]");
  await p.click("#resume");
  assert.equal(await p.innerText("#question"), "架空2");
  assert.equal(await p.innerText("#pattern"), "SVOO");
  await p.route("**/rest/v1/rpc/practice_commit", (r) => r.abort());
  assert.equal(await p.isVisible("#answerTime"), false);
  assert.equal(await p.isVisible("#explanations summary"), false);
  await p.click("#reveal");
  const summary = p.locator("#explanations summary");
  await summary.waitFor();
  assert.equal(await summary.innerText(), "ChatGPTの解説・別解");
  assert.equal(await p.isVisible("#explanations dl:first-of-type"), false);
  await summary.click();
  assert.deepEqual(await p.locator("#explanations dd").allInnerTexts(), [
    "<b>質問</b>",
    "理由",
    "A\nB",
    "質問2",
    "理由2",
    "C",
  ]);
  assert.match(await p.innerText("#answerTime"), /^回答時間 \d+\.\d秒$/);
  await p.locator("#ratings button").nth(2).click();
  await p.waitForFunction(() =>
    document.querySelector("#badge").textContent.includes("エラー"),
  );
  await p.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await p.context().setOffline(true);
  await p.reload();
  await p.waitForFunction(() =>
    document.querySelector("#badge").textContent.includes("エラー"),
  );
  assert.equal((await read()).snapshot.history.length, 1);
  await p.unroute("**/rest/v1/rpc/practice_commit");
  await p.context().setOffline(false);

  const synced = async (page) =>
    page.waitForFunction(
      () => document.querySelector("#badge").textContent === "同期済み",
    );
  await synced(p);
  assert.equal((await read()).snapshot.history.length, 2);
  const pc = await device(false);
  await synced(pc);
  for (const page of [pc, p]) {
    await page.click("#resume");
    assert.equal(await page.innerText("#question"), "架空3");
    await page.click("#reveal");
    assert.equal(await page.isVisible("#explanations summary"), false);
  }
  await pc.locator("#ratings button").nth(1).click();
  await synced(pc);
  await p.locator("#ratings button").nth(3).click();
  await p.waitForFunction(() =>
    document.querySelector("#sync").textContent.includes("競合"),
  );
  const winner = await read();
  assert.equal(winner.snapshot.history.length, 3);
  assert.equal(winner.snapshot.history.at(-1).rating, 2);
  assert.equal(winner.snapshot.session, null);
  await p.click("#back");
  await p.click("[data-page=prefs]");
  await p.waitForSelector("#resolve");
  await p.click("#resolve");
  await p.waitForSelector("#home");
  await synced(p);
  await pc.click("#back");
  await pc.click("[data-page=records]");
  await pc.click("[data-view=questions]");
  await pc.click("#gains > details > summary");
  assert.match(await pc.innerText("#gains"), /× → ○/);
  await pc.click("#gains details details summary");
  assert.match(await pc.innerText("#gains"), /Example 2/);
  await pc.click("#weak > details > summary");
  const ranking = await pc
    .locator("#weak details details summary")
    .allTextContents();
  assert.match(ranking[0], /100%.*架空3/);
  assert.match(ranking[1], /50%.*架空2/);
  await pc.click("[data-page=prefs]");
  await pc.click("#manage");
  await pc.fill("#titleInput", "教材B");
  await pc.setInputFiles("#file", {
    name: "mock.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify([
        { unit: "U", ja: "仮の問題", en: "She gave a book to me." },
      ]),
    ),
  });
  await pc.waitForFunction(
    () => document.querySelector("#edit").options.length === 5,
  );
  await synced(pc);
  await pc.selectOption("#edit", "3");
  await pc.fill("#ja", "編集済み");
  await pc.click("#put");
  await synced(pc);
  await pc.fill("#ja", "新規");
  await pc.fill("#en", "New");
  await pc.fill("#unitInput", "U");
  await pc.click("#put");
  await synced(pc);
  await p.click("[data-page=prefs]");
  await p.click("#retry");
  await p.waitForFunction(() =>
    document.querySelector("#size").textContent.includes("5問"),
  );
  await p.click("[data-page=home]");
  await p.locator("#shelf button").filter({ hasText: "教材B" }).click();
  await p.click("#several");
  await p.click("#clearAll");
  assert.ok(await p.isDisabled("#begin"));
  await p.click("#selectAll");
  assert.match(await p.innerText("#selectedCount"), /2問/);
  await p.click("#toVolume");
  await p.click("#chapters button");
  assert.ok(await p.locator("#sentences small").first().isHidden());
  await p.check("#showEnglish");
  assert.ok(await p.locator("#sentences small").first().isVisible());
  await p.locator("#sentences button").first().click();
  assert.equal(await p.inputValue("#ja"), "編集済み");
  await p.click("#closeLib");
  assert.equal(await p.locator("#sentences button").count(), 2);
  await p.click("#begin");
  assert.equal(await p.innerText("#question"), "編集済み");
  assert.equal(await p.innerText("#pattern"), "SVO");
  console.log(
    "PASS persistent offline queue, reconnect, concurrent device conflict, resolution, bulk import, edit, add, material filtering",
  );

  await p.click("#exit");
  await p.click("[data-page=records]");
  await p.click("[data-view=units]");
  assert.ok(await p.isHidden("#period"));
  assert.match(await p.innerText("#graphs"), /教材B/);
  await p.click("[data-view=trend]");
  for (const metric of ["answers", "rate", "speed", "due"]) {
    await p.click(`#metric button[value="${metric}"]`);
    assert.equal(await p.locator("#graphs .plot").count(), 1);
  }
  assert.ok(await p.isHidden("#period"));
  assert.equal(await p.locator("#graphs .plot div").count(), 7);
  await p.click("[data-page=prefs]");
  await synced(p);
  await p.waitForFunction(
    () =>
      document.querySelector("#timeSync").textContent === "計測データ同期済み",
  );
  const events = await query("select distinct kind from practice_activity");
  for (const k of ["start", "end", "answer", "review"])
    assert(events.some((row) => row.kind === k));
  await p.click("#logout");
  await p.waitForSelector("#login");
  assert.equal(await p.isVisible("#app"), false);
  console.log("PASS login, migration verification, resume, network failure");
} finally {
  await browser.close();
  server.close();
  await db.close();
}
