/** Today's date and the time of day in India (IST, UTC+05:30, no daylight saving). */
export function istNow(now = new Date()): { date: string; minutes: number } {
  const ist = new Date(now.getTime() + 330 * 60_000);
  return { date: ist.toISOString().slice(0, 10), minutes: ist.getUTCHours() * 60 + ist.getUTCMinutes() };
}
