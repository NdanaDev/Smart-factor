// A tiny in-process scheduler (docs/backend-design.md §5: "setInterval, or
// node-cron if needed"). Runs a job once a day at a local time, or every few
// minutes; never two runs of the same job at once, and a failing run never
// stops the next one.

/** Milliseconds from `now` until the next HH:MM local time (today if still ahead, else tomorrow). */
export function msUntil(at, now = new Date()) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(at);
  if (!match) throw new Error(`scheduleDaily: "${at}" is not HH:MM`);
  const next = new Date(now);
  next.setHours(Number(match[1]), Number(match[2]), 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  return next - now;
}

export function scheduleDaily({ name, at, run, now = () => new Date(), setTimer = setTimeout, clearTimer = clearTimeout, log = console.log }) {
  msUntil(at, now());   // a bad time fails at start-up, not at the first run
  const job = repeat({ name, run, delay: () => msUntil(at, now()), setTimer, clearTimer, log });
  log(`[job:${name}] scheduled daily at ${at} (server time)`);
  return job;
}

export function scheduleEvery({ name, everyMs, run, setTimer = setTimeout, clearTimer = clearTimeout, log = console.log }) {
  if (!Number.isInteger(everyMs) || everyMs <= 0) throw new Error(`scheduleEvery: everyMs must be a positive integer, got ${everyMs}`);
  const job = repeat({ name, run, delay: () => everyMs, setTimer, clearTimer, log });
  log(`[job:${name}] scheduled every ${Math.round(everyMs / 60000)} min`);
  return job;
}

function repeat({ name, run, delay, setTimer, clearTimer, log }) {
  let timer = null;
  let running = false;
  let stopped = false;

  async function fire() {
    if (running) {
      log(`[job:${name}] still running from last time; skipped`);
    } else {
      running = true;
      try {
        await run();
      } catch (err) {
        log(`[job:${name}] failed: ${err?.message ?? err}`);
      } finally {
        running = false;
      }
    }
    plan();
  }

  function plan() {
    if (stopped) return;
    timer = setTimer(fire, delay());
    timer?.unref?.();   // a scheduled job never keeps the process alive on its own
  }

  plan();
  return {
    stop() {
      stopped = true;
      if (timer) clearTimer(timer);
    },
    /** Runs now, outside the schedule (tests, demos). */
    runNow: () => fire(),
  };
}
