import {
  activityQueue,
  intervals,
  duration,
  todayStart,
} from "./activity.js?v=6";
import { createClient, get, set, del } from "./vendor.js";
import {
  key,
  normalize,
  counts,
  Journal,
  planRecovery,
  syncVersion,
} from "./sync.js?v=6";
import { url, publishableKey } from "./config.js";
const $ = (id) => document.getElementById(id);
function download(data) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([JSON.stringify(data)], { type: "application/json" }),
  );
  a.download = "english-backup-" + Date.now() + ".json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
export async function connect(apply, schedule) {
  const legacy = localStorage.getItem(key);
  $("backupOld").hidden = !legacy;
  $("backupOld").onclick = () => download(JSON.parse(legacy));
  if (!url || !publishableKey.startsWith("sb_publishable_")) {
    $("authMessage").textContent =
      "Supabaseの接続先を設定してください。READMEの手順をご覧ください。";
    $("login").hidden = true;
    return;
  }
  if ("serviceWorker" in navigator)
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  $("backupOld").hidden = true;
  const client = createClient(url, publishableKey, {
    auth: { detectSessionInUrl: false },
  });
  $("login").onsubmit = async (e) => {
    e.preventDefault();
    const { error } = await client.auth.signInWithPassword({
      email: $("email").value.trim(),
      password: $("password").value,
    });
    if (error)
      $("authMessage").textContent =
        "ログインできません。入力と接続を確認してください。";
    else location.reload();
  };
  const {
    data: { session },
  } = await client.auth.getSession();
  if (!session) return;
  const uid = session.user.id,
    cache = url + "/" + uid;
  if (navigator.onLine) {
    const { data, error } = await client.auth.getUser();
    if (
      (error && error.status >= 400 && error.status < 500) ||
      (!error && data.user?.id !== uid)
    ) {
      $("authMessage").textContent = "もう一度ログインしてください。";
      return;
    }
  }
  let journal;
  $("account").textContent = session.user.email;
  $("logout").onclick = async () => {
    if (
      journal &&
      (journal.state.queue.length ||
        journal.failed ||
        journal.activity.pending())
    ) {
      alert("未同期データを同期または退避してください");
      return;
    }
    if (
      !confirm(
        "この端末からログアウトしますか？ 未同期データがある場合は同期後に操作してください。",
      )
    )
      return;
    if (journal) {
      await journal.writes;
      await del(cache);
    }
    const { error } = await client.auth.signOut({ scope: "local" });
    if (error) alert("通信を確認してください");
    else location.reload();
  };
  client.auth.onAuthStateChange((event, next) => {
    if (next?.user.id !== uid) location.reload();
  });
  const rpc = async (name, args) => {
    const active = (await client.auth.getSession()).data.session;
    if (active?.user.id !== uid) throw Error("session");

    const { data, error } = await client
      .rpc(name, args)
      .abortSignal(AbortSignal.timeout(20000));
    if (error) throw error;
    return data;
  };
  if (navigator.locks) {
    const acquired = await new Promise((resolve) =>
      navigator.locks.request(cache, { ifAvailable: true }, (lock) => {
        resolve(!!lock);
        if (lock) return new Promise(() => {});
      }),
    );
    if (!acquired) {
      $("authMessage").textContent = "別タブを閉じて再読み込みしてください";
      return;
    }
  }
  let state = await get(cache);
  try {
    if (!state) {
      state = { ...(await rpc("practice_read", { known: -1 })), queue: [] };
      await set(cache, state);
    }
  } catch {
    $("authMessage").textContent =
      "接続と利用者登録を確認して再読み込みしてください。";
    $("auth").append($("logout"));
    return;
  }
  const notify = (text) => {
    $("sync").textContent = text;
    $("badge").textContent = text;
    $("verified").textContent = state.result || "";
    $("recover").hidden = !text.includes("競合");
    $("resolve").hidden =
      !text.includes("競合") && !text.includes("照合エラー");
    $("migration").hidden = !!state.revision || !!state.queue.length || !legacy;
    $("migrate").disabled =
      !!state.revision || !!state.queue.length || !$("migrate").onclick;
  };
  journal = new Journal(state, (v) => set(cache, v), rpc, notify, apply);
  const timeKey = cache + ":today";
  let spans = intervals((await get(timeKey)) || [], todayStart()),
    fetching = false,
    syncedDay,
    offline = false;
  function remember(events) {
    spans = intervals([...spans, ...events], todayStart());
    void set(timeKey, spans).catch(() => {
      offline = true;
    });
  }
  journal.explanations = async (qid) => {
    const { data, error } = await client
      .from("question_explanations")
      .select("question_text,explanation,alternatives")
      .eq("user_id", uid)
      .eq("qid", qid);
    return error ? [] : data;
  };
  journal.timeLabel = () => {
    const start = todayStart();
    const ms = intervals(spans, start).reduce((n, e) => n + e.b - e.a, 0);
    if (!ms)
      return offline
        ? "取得できません"
        : syncedDay === start
          ? "未計測"
          : "確認中";
    return duration(ms) + (offline ? "（暫定）" : "");
  };
  async function readActivity(start, end) {
    const rows = [];
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await client
        .from("practice_activity")
        .select("kind,a,b")
        .eq("user_id", uid)
        .gt("b", start)
        .lt("a", end)
        .in("kind", ["answer", "review"])
        .order("a")
        .order("event_id")
        .range(offset, offset + 999)
        .abortSignal(AbortSignal.timeout(15000));
      if (error) throw error;
      rows.push(...data);
      if (data.length < 1000) break;
    }
    return rows;
  }
  journal.dailyTime = async (count) => {
    const today = todayStart(),
      day = 86400000;
    const start = count ? today - (count - 1) * day : 0;
    const rows = await readActivity(start, today + day);
    const byDay = new Map();
    for (const row of [...rows, ...spans]) {
      for (
        let t = Math.max(start, todayStart(row.a));
        t < row.b && t <= today;
        t += day
      ) {
        if (!byDay.has(t)) byDay.set(t, []);
        byDay.get(t).push(row);
      }
    }
    const totals = new Map();
    for (const [t, events] of byDay) {
      const ms = intervals(events, t).reduce((sum, e) => sum + (e.b - e.a), 0);
      if (ms) totals.set(t + 32400000, ms);
    }
    return totals;
  };
  journal.loadTime = async () => {
    if (fetching || document.hidden) return;
    fetching = true;
    const start = todayStart();
    try {
      remember(await readActivity(start, start + 86400000));
      syncedDay = start;
      offline = false;
    } catch {
      offline = true;
    } finally {
      fetching = false;
      document
        .querySelectorAll(".studyTime")
        .forEach((el) => (el.textContent = journal.timeLabel()));
    }
  };
  journal.activity = await activityQueue(
    cache,
    get,
    set,
    rpc,
    (text) => ($("timeSync").textContent = text),
    remember,
  );
  const syncAll = () => {
    journal.sync();
    journal.activity.flush();
  };
  $("recover").onclick = async () => {
    if (journal.busy || journal.failed)
      return alert("同期処理中または保存エラーです");
    journal.busy = true;
    try {
      await journal.writes;
      const remote = await rpc("practice_read", { known: -1 });
      const original = structuredClone(state);
      const next = planRecovery(original, remote, schedule);
      const added = next.queue[0].patch.history.length;
      const stamp = Date.now();
      await set(cache + ":recovery:" + stamp, { original, remote });
      if (
        state.revision !== original.revision ||
        state.queue.length !== original.queue.length ||
        $("prefs").hidden
      )
        return;
      if (
        !confirm(
          `回答IDで照合しました。端末 ${original.snapshot.history.length}回・サーバー ${remote.snapshot.history.length}回。\n端末から${added}回を追加し、合計${next.snapshot.history.length}回になります。\n両方の履歴とサーバーの教材を残し、途中の練習と設定はこの端末を使用します。両方の状態を端末に退避済みです。統合しますか？`,
        )
      )
        return;
      if (!apply(next.snapshot)) return;
      Object.assign(state, next);
      await journal.store();
      notify("統合中");
    } catch (e) {
      return alert("統合を停止しました。" + e.message);
    } finally {
      journal.busy = false;
    }
    await journal.sync();
  };
  $("resolve").onclick = async () => {
    if (
      journal.busy ||
      !confirm(
        "端末版をファイルに退避してサーバー版に切り替えます。未同期分は自動統合されません。続けますか？",
      )
    )
      return;
    journal.failed = true;
    download(state.snapshot);
    await journal.writes;
    await set(cache + ":conflict:" + Date.now(), state);
    await del(cache);
    location.reload();
  };
  if (legacy) {
    $("backupOld").hidden = false;
    $("prefs").append($("backupOld"));
    try {
      const old = normalize(JSON.parse(legacy));
      $("totals").textContent = counts(old);
      $("migrate").onclick = () => {
        if (!confirm("この端末の旧データを表示中のアカウントに送信しますか？"))
          return;
        journal.save(old, true);
        apply(old);
      };
    } catch {
      $("totals").textContent = "旧データの形式を確認してください";
      $("migrate").disabled = true;
    }
  }
  $("retry").textContent = `今すぐ同期（v${syncVersion}）`;
  $("retry").onclick = syncAll;
  addEventListener("online", syncAll);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) syncAll();
  });
  setInterval(syncAll, 15000);
  $("auth").hidden = true;
  $("app").hidden = false;
  notify(
    state.queue.length ? "未同期 " + state.queue.length + "件" : "同期確認中",
  );
  setTimeout(syncAll, 0);
  return journal;
}
