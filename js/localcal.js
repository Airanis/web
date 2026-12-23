// Repeating events expanded in the browser (local mode has no harness), as the Android app does (LocalCalendar):
// the RRULEs the apps and the harness write — FREQ DAILY/WEEKLY/MONTHLY/YEARLY, INTERVAL, BYDAY (weekly), UNTIL, COUNT.
// Occurrences have the harness's form: {eventId, title, start, end (ISO), allDay, notes, location, readOnly, recurrent}.

const DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

function untilMs(v) {
  const s = String(v).trim();
  const m = s.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z?))?$/);
  if (!m) return Infinity;
  if (!m[4]) return new Date(+m[1], m[2] - 1, +m[3] + 1).getTime() - 1;
  return m[7] ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
}

function occurrence(e, start, end) {
  return { eventId: e.id, title: e.title || "", start: new Date(start).toISOString(), end: new Date(end).toISOString(), allDay: !!e.allDay,
    notes: e.notes || "", location: e.location || "", readOnly: !!e.readOnly || !!e.source, recurrent: !!e.rrule };
}

export function expand(e, from, to) {
  const length = e.end - e.start;
  if (!e.rrule) return e.end >= from && e.start < to ? [occurrence(e, e.start, e.end)] : [];
  const parts = Object.fromEntries(String(e.rrule).replace(/^RRULE:/, "").split(";").map((p) => p.split("=")).filter((p) => p.length === 2).map(([k, v]) => [k.toUpperCase(), v]));
  const freq = (parts.FREQ || "").toUpperCase();
  if (!["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(freq)) return [occurrence(e, e.start, e.end)];
  const interval = Math.max(1, parseInt(parts.INTERVAL, 10) || 1);
  const count = parseInt(parts.COUNT, 10) || 0;
  const until = parts.UNTIL ? untilMs(parts.UNTIL) : Infinity;
  const byDay = (parts.BYDAY || "").split(",").map((d) => DAYS.indexOf(d.slice(-2).toUpperCase())).filter((d) => d >= 0);
  const first = new Date(e.start);
  const startDay = first.getDate();
  const out = [];
  let n = 0;
  for (let step = 0; step < 20000; step++) {
    const base = new Date(first);
    if (freq === "DAILY") base.setDate(base.getDate() + step * interval);
    else if (freq === "WEEKLY") base.setDate(base.getDate() + 7 * step * interval);
    else if (freq === "MONTHLY") {
      base.setDate(1); base.setMonth(base.getMonth() + step * interval);
      if (startDay > new Date(base.getFullYear(), base.getMonth() + 1, 0).getDate()) continue;
      base.setDate(startDay);
    } else { base.setFullYear(base.getFullYear() + step * interval); if (base.getDate() !== startDay) continue; }
    let starts = [base.getTime()];
    if (freq === "WEEKLY" && byDay.length) {
      const monday = new Date(base); monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
      starts = byDay.map((d) => { const x = new Date(monday); x.setDate(x.getDate() + ((d + 6) % 7)); return x.getTime(); }).sort((a, b) => a - b).filter((s) => s >= e.start);
    }
    for (const s of starts) {
      if (s > until || (count && n >= count) || s >= to) return out;
      n++;
      if (s + length >= from) out.push(occurrence(e, s, s + length));
    }
  }
  return out;
}

/** Occurrences of [events] between two days (YYYY-MM-DD, end excluded), sorted. */
export function occurrences(events, start, end) {
  const [a, b] = [start, end].map((d) => { const [y, m, dd] = d.split("-").map(Number); return new Date(y, m - 1, dd).getTime(); });
  return events.flatMap((e) => expand(e, a, b)).sort((x, y) => Date.parse(x.start) - Date.parse(y.start));
}
