// Due rules and reminder timing. "Today" is the machine's local date.

const pad = (n) => String(n).padStart(2, '0');

export function localDateKey(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function dueShows(shows, lastTakenAtByShowId, now) {
  const today = localDateKey(now);
  return shows.filter((s) => {
    if (s.status !== 'active') return false;
    if (!(new Date(s.startsAt).getTime() > now.getTime())) return false;
    const last = lastTakenAtByShowId && lastTakenAtByShowId[s.id];
    return !(last && localDateKey(new Date(last)) === today);
  });
}

export function showsToFinish(shows, now) {
  return shows.filter(
    (s) => (s.status === 'active' || s.status === 'paused') && new Date(s.startsAt).getTime() <= now.getTime(),
  );
}

export function nextReminderAt(timeHHMM, now) {
  const [h, m] = timeHHMM.split(':').map(Number);
  const t = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m, 0, 0);
  if (t.getTime() > now.getTime()) return t;
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, h, m, 0, 0);
}
