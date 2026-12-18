import { readFileSync } from "node:fs";
import { StudyClock } from "../activity.js";
import assert from "node:assert/strict";
const report = Function(
  readFileSync("gas/metrics.js", "utf8") + ";return buildReport",
)();
const DAY = 86400000,
  start = Date.parse("2026-12-20T14:59:30Z");
let now = start;
const t = [],
  c = new StudyClock(
    (e) => t.push([e.a, e.b, e.kind, e.run]),
    () => now,
  );
c.start();
now += 12000;
c.reveal();
now += 18000;
c.pause();
now += 5 * DAY;
c.resume();
now += 180000;
c.end();
assert.equal(c.answer, 12000);
assert.equal(c.review, 78000);
assert.equal(c.total, 90000);
t.push([start + 2000, start + 20000, "answer", "phone"]);
t.push([start + 20000, start + 40000, "review", "pc"]);
const q = [
  ["a", "M", "U", 1, start + 8 * DAY],
  ["b", "M", "U", 2, null],
];
const h = [
  ["a", start, 1, 10, 1],
  ["a", start + 7 * DAY, 4, 4, 1],
  ["b", start + 7 * DAY, 1, 21, 1],
];
const src = { v: 1, now: start + 9 * DAY, q, h, t };
const [d, w, u, qs, due] = report(src);
assert.deepEqual(report(src), report(src));
assert.equal(d[1][1], 0.5);
assert.equal(d[2][1], 0.167);
assert.equal(d.at(-1)[2], 1.667);
for (const r of [w.at(-1), d.at(-1)]) {
  assert.deepEqual(r.slice(5, 14), [1, 21, 0, 1, 4, 100, 1, 6, 3]);
  assert.equal(r[17], 100);
}
assert.equal(due[1][2], 1);
assert.equal(u[1][4], 50);
assert.equal(report({ ...src, t: [] })[0][1][1], "");
console.log(
  "PASS active time, hidden/idle exclusion, cross-device union, JST split, matched cohort, delayed review, missing time",
);
const { activityQueue } = await import("../activity.js");
let stored = [],
  fail = true;
const table = new Map(),
  seen = [];
const newQueue = () =>
  activityQueue(
    "device",
    async () => structuredClone(stored),
    async (_, v) => (stored = structuredClone(v)),
    async (_, args) => {
      for (const event of args.events) table.set(event.id, event);
      if (fail) throw Error("lost acknowledgement");
    },
    (m) => seen.push(m),
  );
let queue = await newQueue();
queue.send({ id: "one", a: 1, b: 4, kind: "answer" });
await queue.flush();
assert(queue.pending());
queue = await newQueue();
fail = false;
await queue.flush();
assert.equal(table.size, 1);
assert.equal(stored.length, 0);
assert(!queue.pending());
const late = report({
  ...src,
  t: [...t, [start - 10000, start, "answer", "late"]],
});
assert.equal(late[0][1][1], 0.667);
assert.equal(late[0].at(-1)[2], 1.833);
console.log(
  "PASS durable outbox, retry after lost ACK, late interval recomputation",
);
assert.equal(report(src)[5].length, 5);
assert.deepEqual(report(src)[5][2].slice(9, 12), [1, 6, 3]);
// Exercise the same writer used by Apps Script without credentials.
const writes = [];
const props = new Map([["reader", "test"]]);
const remote = Function(
  "LockService",
  "PropertiesService",
  "ScriptApp",
  "Utilities",
  "Sheets",
  "UrlFetchApp",
  readFileSync("gas/metrics.js", "utf8") +
    readFileSync("gas/Code.js", "utf8") +
    ";return {syncStudy,TARGETS,SHEET_IDS}",
)(
  { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
  {
    getUserProperties: () => ({
      getProperty: (k) => props.get(k),
      setProperty: (k, v) => props.set(k, v),
    }),
  },
  { getProjectTriggers: () => [] },
  { formatDate: () => "2026-12-16 13:35:00" },
  {
    Spreadsheets: {
      get: () => ({
        sheets: remote.TARGETS.map((title, i) => ({
          properties: {
            title,
            sheetId: remote.SHEET_IDS[i],
            gridProperties: { rowCount: 500, columnCount: 27 },
          },
        })),
      }),
      batchUpdate: (body) => writes.push(body),
    },
  },
  {
    fetch: () => ({
      getResponseCode: () => (props.get("failure") ? 503 : 200),
      getContentText: () => JSON.stringify(src),
    }),
  },
);
remote.syncStudy();
remote.syncStudy();
assert.deepEqual(writes[0], writes[1]);
assert.equal(writes[0].requests.length, 14);
props.set("failure", true);
assert.throws(() => remote.syncStudy(), /実績取得/);
assert(
  writes
    .at(-1)
    .requests.every((x) => x.updateCells.start.sheetId === 1836141006),
);
console.log(
  "PASS Apps Script writer idempotency, trend columns, error status isolation",
);

import { intervals, duration, todayStart } from "../activity.js";
const midnight = Date.parse("2026-12-17T15:00:00Z");
assert.equal(todayStart(midnight), midnight);
assert.equal(todayStart(midnight - 1), midnight - DAY);
const events = [
  { kind: "answer", a: midnight - 8000, b: midnight + 2000 },
  { kind: "review", a: midnight + 1000, b: midnight + 5000 },
  { kind: "idle", a: midnight + 5000, b: midnight + 6000 },
  { kind: "answer", a: midnight + DAY - 2000, b: midnight + DAY + 2000 },
];
const cached = intervals(events, midnight);
assert.deepEqual(intervals([...cached, ...events], midnight), cached);
assert.equal(
  cached.reduce((n, e) => n + e.b - e.a, 0),
  7000,
);
assert.equal(duration(1347088), "22分27秒");
assert.equal(duration(3601000), "1時間0分01秒");
