// Reminder helpers (pure).
import { localDateKey } from './due.js';

/** True if the reminder time has passed today and no reminder has run yet today. */
export function shouldCatchUp({ reminderOn, reminderTime, lastReminderDate }, now) {
  if (!reminderOn) return false;
  const [h, m] = String(reminderTime).split(':').map(Number);
  const t = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m, 0, 0);
  return now.getTime() >= t.getTime() && lastReminderDate !== localDateKey(now);
}

/** Notification text for the due shows. */
export function reminderNotification(shows) {
  const names = [...new Set(shows.map((s) => s.name))].join(', ');
  const n = shows.length;
  return {
    title: `Price check: ${names}`,
    message: n === 1 ? 'Click to open it and check prices.' : `Click to open all ${n} shows and check prices.`,
  };
}
