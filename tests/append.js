import assert from "node:assert/strict";
import { Journal, canonical } from "../sync.js";
for (const mode of [
  "append",
  "answer",
  "edit",
  "busy",
  "gap",
  "localEdit",
  "missing",
]) {
  const data = [{ id: "a", en: "Test" }],
    history = [{ answerId: "old", id: "a" }];
  const remote = { data: [...data, { id: "b" }], history, cards: {} };
  const queue = Array.from({ length: 121 }, (_, i) => ({
    operation_id: String(i),
    patch: { history: [{ answerId: String(i), id: "a" }], cards: { a: i } },
  }));
  const state = {
    revision: 5,
    queue,
    snapshot: {
      data,
      history: [...history, ...queue.flatMap((q) => q.patch.history)],
      cards: { a: 120 },
    },
  };
  if (mode === "answer") remote.history = [...history, { answerId: "other" }];
  if (mode === "edit") remote.data[0] = { id: "a", en: "changed" };
  if (mode === "localEdit") queue[0].patch.data = data;
  if (mode === "missing") state.snapshot.history.pop();
  let rev = mode === "gap" ? 7 : 6,
    status;
  const before = canonical(state);
  const journal = new Journal(
    state,
    async () => {},
    async (name, args) => {
      if (name === "practice_read")
        return {
          revision: rev,
          snapshot: args.known === rev ? undefined : remote,
        };
      if (args.expected !== rev) throw { code: "PT409" };
      assert.equal(args.operation_id, String(rev - 6));
      return ++rev;
    },
    (s) => (status = s),
    () => mode !== "busy",
  );
  await journal.sync();
  if (mode === "append") {
    assert.equal(status, "同期済み");
    assert.equal(state.snapshot.history.length, 122);
    assert.equal(state.snapshot.data.length, 2);
    assert.equal(queue.length, 0);
    assert.equal(rev, 127);
  } else {
    assert.match(status, /競合/);
    assert.equal(canonical(state), before);
  }
}
