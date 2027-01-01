/** Today's date in India (IST), as YYYY-MM-DD. Business dates follow the office calendar (§18). */
export function todayIst(now = new Date()): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

/** The year in India (IST), for numbers such as NWA-2027-000001. */
export function yearIst(now = new Date()): number {
  return Number(todayIst(now).slice(0, 4));
}

export function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
