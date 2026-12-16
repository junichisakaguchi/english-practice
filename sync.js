export const syncVersion = 5;
export const key = "english-practice-v1";
export const questionId = (q) => q.id || q.unit + "|" + q.ja;
export const book = (q) => q.material || "既存教材";
export function normalize(s) {
  const data = (s.data || []).map((q) => ({
    ...q,
    id: questionId(q),
    material: book(q),
  }));
  if (
    new Set(data.map((q) => String(q.id))).size !== data.length ||
    data.some(
      (q) =>
        !["string", "number"].includes(typeof q.id) ||
        !["material", "unit", "ja", "en"].every(
          (k) => typeof q[k] === "string",
        ),
    )
  )
    throw Error("教材の形式またはIDを確認してください");
  for (const card of Object.values(s.cards || {})) {
    if (
      !Number.isFinite(card?.due) ||
      !Number.isFinite(Date.parse(card?.fsrsCard?.due))
    )
      throw Error("カードの形式を確認してください");
  }
  const history = (s.history || []).map((h) => {
    if (
      !Number.isFinite(Date.parse(h.date)) ||
      ![1, 2, 3, 4].includes(h.rating)
    )
      throw Error("履歴の形式を確認してください");
    const matches =
      h.id == null
        ? data.filter((q) => q.unit === h.unit && q.ja === h.ja)
        : [];
    return {
      ...h,
      ...(matches.length === 1 ? { id: matches[0].id } : {}),
      answerId: h.answerId || crypto.randomUUID(),
    };
  });
  return {
    version: 2,
    data,
    history,
    cards: s.cards || {},
    settings: s.settings || {},
    session: s.session || null,
  };
}
export function counts(s) {
  return (
    "教材 " +
    new Set(s.data.map(book)).size +
    "件・単元 " +
    new Set(s.data.map((q) => JSON.stringify([book(q), q.unit]))).size +
    "件・問題 " +
    s.data.length +
    "問・回答 " +
    s.history.length +
    "件・カード " +
    Object.keys(s.cards).length +
    "件・途中 " +
    Number(!!s.session) +
    "件・設定 " +
    Object.keys(s.settings).length +
    "項目"
  );
}
export const canonical = (x) =>
  JSON.stringify(x, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        )
      : v,
  );
export class Journal {
  constructor(state, persist, rpc, notify, apply) {
    Object.assign(this, { state, persist, rpc, notify, apply });
    this.writes = Promise.resolve();
  }
  store() {
    const copy = structuredClone(this.state);
    this.writes = this.writes
      .then(() => this.persist(copy))
      .catch((e) => {
        this.failed = true;
        this.notify("保存エラー・バックアップしてください");
        throw e;
      });
    return this.writes;
  }
  save(snapshot, initial = false) {
    const s = this.state,
      prev = s.snapshot;
    if (initial && (s.revision || s.queue.length))
      throw Error("移行・復元は空のアカウント専用です");
    const history = snapshot.history.slice(prev.history.length);
    const patch = {
      history,
      settings: snapshot.settings,
      session: snapshot.session,
      cards: initial
        ? snapshot.cards
        : Object.fromEntries(history.map((h) => [h.id, snapshot.cards[h.id]])),
    };
    if (initial || canonical(prev.data) !== canonical(snapshot.data))
      patch.data = snapshot.data;
    s.queue.push({
      operation_id: crypto.randomUUID(),
      patch: structuredClone(patch),
    });
    s.snapshot = structuredClone(snapshot);
    if (initial) s.verify = structuredClone(snapshot);
    this.notify("未同期 " + s.queue.length + "件");
    this.store()
      .then(() => this.sync())
      .catch(() => {});
  }
  async acceptAppendedMaterial() {
    const s = this.state;
    const stop = (reason) => {
      this.detail = reason + "・端末 " + s.snapshot.history.length + "回";
      return false;
    };
    if (!s.revision || s.verify) return stop("移行中");
    const { revision, snapshot: remote } = await this.rpc("practice_read", {
      known: -1,
    });
    const local = s.snapshot;
    const stopAt = (reason) => stop(reason + " " + s.revision + "→" + revision);
    if (revision !== s.revision + 1 || !remote) return stopAt("更新番号");
    if (s.queue.some(({ patch }) => "data" in patch))
      return stopAt("端末の教材変更");
    if (remote.data.length <= local.data.length) return stopAt("教材数");
    if (
      canonical(remote.data.slice(0, local.data.length)) !==
      canonical(local.data)
    )
      return stopAt("教材内容");
    // The uncommitted answers must be exactly the local history suffix.
    const pending = s.queue.flatMap(({ patch }) => patch.history);
    const ids = new Set(local.history.map((h) => h.answerId));
    if (
      ids.size !== local.history.length ||
      ids.has(undefined) ||
      canonical([...remote.history, ...pending]) !== canonical(local.history)
    )
      return stopAt("回答履歴");
    const cards = Object.assign(Object.create(null), remote.cards);
    for (const { patch } of s.queue) Object.assign(cards, patch.cards);
    if (canonical(cards) !== canonical(local.cards))
      return stopAt("復習カード");
    const merged = { ...local, data: remote.data };
    if (!this.apply(merged)) return stopAt("ホームに戻ってください");
    s.snapshot = merged;
    s.revision = revision;
    await this.store();
    return true;
  }
  async sync() {
    if (this.busy || this.failed) return;
    this.busy = true;
    const s = this.state;
    try {
      while (s.queue.length || s.verify) {
        await this.writes;
        // A lost response after COMMIT must be verified before later answers.
        if (s.verify && s.revision > 0) {
          const { snapshot } = await this.rpc("practice_read", { known: -1 });
          if (canonical(snapshot) !== canonical(s.verify))
            throw Error("verification");
          s.result = "移行・復元を照合済み　" + counts(snapshot);
          delete s.verify;
          await this.store();
          continue;
        }
        let revision;
        try {
          revision = await this.rpc("practice_commit", {
            expected: s.revision,
            ...s.queue[0],
          });
        } catch (error) {
          if (error.code === "PT409" && (await this.acceptAppendedMaterial()))
            continue;
          throw error;
        }
        s.revision = revision;
        s.queue.shift();
        if (s.queue.length) this.notify("同期中・残り" + s.queue.length + "件");
        await this.store();
      }
      const remote = await this.rpc("practice_read", { known: s.revision });
      if (s.queue.length) {
        queueMicrotask(() => this.sync());
        return;
      }
      if (remote.snapshot) {
        if (!this.apply(remote.snapshot))
          return this.notify("別端末で更新あり・終了後に同期");
        s.revision = remote.revision;
        s.snapshot = remote.snapshot;
        await this.store();
      }
      this.notify(s.queue.length ? "未同期" : "同期済み");
    } catch (e) {
      this.notify(
        this.failed
          ? "保存エラー"
          : e.code === "PT409"
            ? "同期エラー・別端末と競合（" + this.detail + "）"
            : e.message === "verification"
              ? "移行照合エラー"
              : "同期エラー・自動再試行中（未同期 " + s.queue.length + "件）",
      );
    } finally {
      this.busy = false;
    }
  }
}

// Explicit recovery only. Keep the original queue until the replacement is durable.
export function planRecovery(state, remote, schedule) {
  const local = state.snapshot,
    server = remote.snapshot;
  if (
    !server ||
    state.verify ||
    !state.revision ||
    remote.revision <= state.revision ||
    !state.queue.length
  )
    throw Error("更新状態を確認してください");
  const questions = new Map(server.data.map((q) => [String(q.id), q]));
  if (
    local.data.some(
      (q) => canonical(q) !== canonical(questions.get(String(q.id))),
    )
  )
    throw Error("教材の編集内容が異なります");
  const byId = new Map(server.history.map((h) => [h.answerId, h]));
  const seen = new Set(),
    pending = new Set(
      state.queue.flatMap((x) => x.patch.history.map((h) => h.answerId)),
    );
  const history = [],
    localOnly = new Set();
  for (const h of local.history) {
    if (!h.answerId || seen.has(h.answerId)) throw Error("回答IDの重複");
    seen.add(h.answerId);
    if (byId.has(h.answerId)) {
      if (canonical(byId.get(h.answerId)) !== canonical(h))
        throw Error("同じ回答IDで内容が異なります");
    } else {
      if (!pending.has(h.answerId) || !questions.has(String(h.id)))
        throw Error("未同期一覧と回答が一致しません");
      history.push(h);
      localOnly.add(String(h.id));
    }
  }
  if (!history.length || [...pending].some((id) => !seen.has(id)))
    throw Error("未同期回答を確認してください");
  const other = server.history.filter((h) => !seen.has(h.answerId));
  const changed = new Set(other.map((h) => String(h.id)));
  const cards = Object.create(null);
  for (const id of localOnly) {
    if (!local.cards[id]?.fsrsCard) throw Error("復習カードがありません");
    if (!changed.has(id)) {
      cards[id] = local.cards[id];
      continue;
    }
    let card = server.cards[id];
    if (!card?.fsrsCard) throw Error("サーバーの復習カードがありません");
    const extra = other.filter((h) => String(h.id) === id);
    let last = Math.max(
      ...server.history
        .filter((h) => String(h.id) === id)
        .map((h) => Date.parse(h.date)),
    );
    for (const h of history.filter((h) => String(h.id) === id)) {
      const at = Date.parse(h.date);
      if (
        !(at > last) ||
        extra.some(
          (x) =>
            at - Date.parse(x.date) < 60000 || (h.runId && h.runId === x.runId),
        )
      )
        throw Error("同じ問題の回答時刻が競合しています");
      card = schedule(card, h.rating, at);
      last = at;
    }
    cards[id] = card;
  }
  const patch = {
    history,
    cards,
    session: local.session,
    settings: local.settings,
  };
  return {
    revision: remote.revision,
    queue: [{ operation_id: crypto.randomUUID(), patch }],
    snapshot: {
      ...local,
      data: server.data,
      history: [...server.history, ...history],
      cards: { ...server.cards, ...cards },
    },
  };
}
