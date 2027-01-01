/** "17 s", "15 min", "24 h": how long a limit lasts, rounded up so nobody retries too early. */
export function formatWait(seconds) {
  if (seconds < 120) return seconds + ' s';
  if (seconds < 7200) return Math.ceil(seconds / 60) + ' min';
  return Math.ceil(seconds / 3600) + ' h';
}
