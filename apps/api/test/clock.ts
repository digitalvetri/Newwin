/**
 * The test clock (A5 of docs/NEWWIN_FINAL.md). It exists only here: the app has no switch for it.
 * It moves `Date` in this Node process, `now()` in the test's own throw-away database, and `Date` in
 * the test browser. All three run on, by the same distance ahead of the real clock.
 */
import pg from 'pg';
import type { Page } from './screens';

const Real = globalThis.Date;
let ahead = 0;
const at = () => Real.now() + ahead;

/** Must run on a fresh database, before the app connects. */
export async function installClock(ownerUrl: string) {
  const c = new pg.Client({ connectionString: ownerUrl });
  await c.connect();
  try {
    await c.query(`
      CREATE TABLE public.test_clock (ahead interval NOT NULL);
      INSERT INTO public.test_clock VALUES ('0');
      GRANT SELECT ON public.test_clock TO PUBLIC;
      CREATE FUNCTION public.now() RETURNS timestamptz LANGUAGE sql STABLE AS 'SELECT pg_catalog.now() + (SELECT ahead FROM public.test_clock)';
      CREATE OR REPLACE FUNCTION public.business_today() RETURNS date LANGUAGE sql STABLE AS $$ SELECT (public.now() AT TIME ZONE 'Asia/Kolkata')::date $$;
      DO $$ DECLARE r record; BEGIN
        FOR r IN SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND column_default = 'now()' AND table_name IN (SELECT tablename FROM pg_tables WHERE schemaname = 'public') LOOP
          EXECUTE format('ALTER TABLE public.%I ALTER COLUMN %I SET DEFAULT public.now()', r.table_name, r.column_name);
        END LOOP;
        EXECUTE format('ALTER DATABASE %I SET search_path = public, pg_catalog', current_database());
      END $$;`);
  } finally {
    await c.end();
  }
  globalThis.Date = new Proxy(Real, {
    construct: (t, args, to) => Reflect.construct(t, args.length ? args : [at()], to === globalThis.Date ? t : to) as object,
    get: (t, k) => (k === 'now' ? at : Reflect.get(t, k)),
    apply: () => new Real(at()).toString(),
  });
}

/** Moves every clock to this moment, for example '2027-02-01T10:00:00+05:30'. Never back. */
export async function goTo(ownerUrl: string, moment: string) {
  const to = Real.parse(moment) - Real.now();
  if (to < ahead) throw new Error(`the test clock only goes forward: ${moment}`);
  ahead = to;
  const c = new pg.Client({ connectionString: ownerUrl });
  await c.connect();
  await c.query('UPDATE public.test_clock SET ahead = make_interval(secs => $1)', [ahead / 1000]);
  await c.end();
}
/** Lets some minutes pass, as they do between two customers. */
export const minutes = (ownerUrl: string, n: number) => goTo(ownerUrl, new Real(at() + n * 60_000).toISOString());
export const restoreClock = () => { globalThis.Date = Real; ahead = 0; };

/** The pages opened after this show the test time too. */
export async function browserClock(p: Page) {
  await p.addInitScript(`(() => { const R = Date, a = ${ahead}; globalThis.Date = new Proxy(R, { construct: (t, x, n) => Reflect.construct(t, x.length ? x : [R.now() + a], t), get: (t, k) => k === 'now' ? () => R.now() + a : Reflect.get(t, k) }); })()`);
}

export const today = () => new Real(at() + 330 * 60_000).toISOString().slice(0, 10);
export const addDays = (d: string, n: number) => new Real(Real.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
