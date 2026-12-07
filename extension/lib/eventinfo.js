// Event id, date and time zone helpers. Pure ES module: runs in Chrome and Node.

const CITY_ZONES = {
  'new york': 'America/New_York', 'los angeles': 'America/Los_Angeles', 'chicago': 'America/Chicago',
  'houston': 'America/Chicago', 'phoenix': 'America/Phoenix', 'philadelphia': 'America/New_York',
  'san antonio': 'America/Chicago', 'san diego': 'America/Los_Angeles', 'dallas': 'America/Chicago',
  'san jose': 'America/Los_Angeles', 'austin': 'America/Chicago', 'jacksonville': 'America/New_York',
  'fort worth': 'America/Chicago', 'columbus': 'America/New_York', 'charlotte': 'America/New_York',
  'san francisco': 'America/Los_Angeles', 'indianapolis': 'America/Indiana/Indianapolis',
  'seattle': 'America/Los_Angeles', 'denver': 'America/Denver', 'washington': 'America/New_York',
  'boston': 'America/New_York', 'el paso': 'America/Denver', 'nashville': 'America/Chicago',
  'detroit': 'America/Detroit', 'oklahoma city': 'America/Chicago', 'portland': 'America/Los_Angeles',
  'las vegas': 'America/Los_Angeles', 'memphis': 'America/Chicago', 'louisville': 'America/Kentucky/Louisville',
  'baltimore': 'America/New_York', 'boulder': 'America/Denver', 'morrison': 'America/Denver',
};

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

export function eventIdFromUrl(url) {
  const m = /\/event\/(\d+)/.exec(url || '');
  return m ? m[1] : null;
}

export function yearFromUrl(url) {
  const m = /-(\d{1,2})-(\d{1,2})-(\d{4})(?:\/|$|\?)/.exec(url || '');
  return m ? Number(m[3]) : null;
}

export function guessTimeZone(city, fallback = Intl.DateTimeFormat().resolvedOptions().timeZone) {
  return CITY_ZONES[String(city || '').trim().toLowerCase()] || fallback;
}

function offsetMinutes(utcMs, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(new Date(utcMs));
  const v = {};
  for (const p of parts) v[p.type] = Number(p.value);
  const asUtc = Date.UTC(v.year, v.month - 1, v.day, v.hour, v.minute, v.second);
  return Math.round((asUtc - Math.floor(utcMs / 1000) * 1000) / 60000);
}

const pad = (n) => String(n).padStart(2, '0');

export function toStartsAt({ year, month, day, hour, minute }, timeZone) {
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  // Two-pass: guess offset at wall-as-UTC, then refine at the resulting instant.
  let off = offsetMinutes(wall, timeZone);
  off = offsetMinutes(wall - off * 60000, timeZone);
  const sign = off < 0 ? '-' : '+';
  const a = Math.abs(off);
  return `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:00${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

export function parseHeaderDate(text, urlYear) {
  const m = /([A-Za-z]{3})[a-z]*\s+(\d{1,2})\s*[•,\-]?\s*(\d{1,2}):(\d{2})\s*([AP]M)/i.exec(text || '');
  if (!m) return null;
  const month = MONTHS[m[1].toLowerCase()];
  if (!month) return null;
  let hour = Number(m[3]) % 12;
  if (m[5].toUpperCase() === 'PM') hour += 12;
  return { year: urlYear, month, day: Number(m[2]), hour, minute: Number(m[4]) };
}
