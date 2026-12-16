// Each foreground run owns a separate id. Timestamps are epoch ms, never inferred.
export class StudyClock {
  constructor(send, now = Date.now, uuid = () => crypto.randomUUID()) {
    Object.assign(this, { send, now, uuid });
  }
  event(kind, a = this.now(), b = a) {
    this.send({ id: this.uuid(), run: this.run, kind, a, b });
  }
  start() {
    if (this.run) return;
    this.run = this.uuid();
    this.total = 0;
    this.cursor = this.last = this.now();
    this.event("start", this.cursor);
    this.question();
  }
  question() {
    if (!this.paused) this.cursor = this.last = this.now();
    this.phase = "answer";
    this.answer = 0;
    this.review = 0;
  }
  tick() {
    if (!this.run || this.paused || this.idle) return;
    const now = this.now(),
      stop = Math.min(now, this.last + 60000);
    if (stop < this.cursor) {
      this.cursor = this.last = now;
      return;
    }
    if (stop > this.cursor) {
      this.event(this.phase, this.cursor, stop);
      this[this.phase] += stop - this.cursor;
      this.total += stop - this.cursor;
      this.cursor = stop;
    }
    if (now >= this.last + 60000) {
      this.idle = true;
      this.event("idle", stop);
    }
  }
  activity() {
    if (!this.run || this.paused) return;
    this.tick();
    if (this.idle || this.cursor == null) {
      this.cursor = this.now();
      this.idle = false;
    }
    this.last = this.now();
  }
  reveal() {
    this.activity();
    this.phase = "review";
  }
  pause() {
    if (!this.run || this.paused) return;
    this.tick();
    this.paused = true;
    this.event("pause");
  }
  resume() {
    if (!this.run || !this.paused) return;
    this.paused = false;
    this.cursor = this.last = this.now();
    this.idle = false;
    this.event("resume");
  }
  end() {
    if (!this.run) return;
    this.tick();
    this.event("end");
    this.run = null;
    this.paused = false;
    this.cursor = null;
    this.idle = false;
  }
}
export async function activityQueue(cache, get, set, rpc, notify) {
  const key = cache + ":activity-v1";
  const queue = (await get(key)) || [];
  let writing = Promise.resolve(),
    busy = false,
    failed = false;
  function store() {
    const copy = queue.slice();
    writing = writing
      .then(() => set(key, copy))
      .then(() => {
        failed = false;
      })
      .catch(() => {
        failed = true;
        notify("計測データの端末保存エラー");
      });
  }
  async function flush() {
    if (busy || !queue.length) return;
    busy = true;
    try {
      while (queue.length) {
        const batch = queue.slice(0, 200);
        await writing;
        await rpc("record_activity", { events: batch });
        queue.splice(0, batch.length);
        store();
        await writing;
      }
      if (!failed) notify("計測データ同期済み");
    } catch {
      notify("計測データ未同期・再試行中");
    } finally {
      busy = false;
    }
  }
  return {
    flush,
    pending: () => !!queue.length || failed,
    send(e) {
      queue.push(e);
      store();
      notify("計測データ未同期");
      if (["pause", "end"].includes(e.kind)) void flush();
    },
  };
}
