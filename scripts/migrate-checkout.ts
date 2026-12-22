/**
 * One-step database update for paid packages (Razorpay checkout). Use this on the live database
 * instead of `npm run db:push`.
 *
 * Creates (only if missing): packages, package_courses, orders, with their indexes.
 * Adds (only if missing): enrollments.access_expires_at, packages.video_hours, packages.course_duration_days.
 * Checks the enrollments (user_id, course_id) unique index that checkout relies on.
 *
 * Changes nothing else, never deletes data, runs in one transaction (all or nothing), safe to re-run.
 * Does NOT create sample packages or courses: create real packages in Admin -> Packages & Transactions.
 *
 * Run: npx tsx scripts/migrate-checkout.ts   (uses DATABASE_URL from .env or the environment)
 */
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
dotenv.config({ path: path.join(projectRoot, ".env") });

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set. Copy .env.example to .env and set your Postgres connection string.");
  process.exit(1);
}

const { pool } = await import("../server/db");

const steps: [string, string][] = [
  [
    "packages table",
    `CREATE TABLE IF NOT EXISTS packages (
      id SERIAL PRIMARY KEY,
      tenant_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      slug TEXT NOT NULL,
      description TEXT,
      tier TEXT,
      price_paise INTEGER NOT NULL,
      original_price_paise INTEGER,
      currency TEXT NOT NULL DEFAULT 'INR',
      access_days INTEGER,
      features JSONB NOT NULL DEFAULT '[]'::jsonb,
      is_active BOOLEAN NOT NULL DEFAULT true,
      publish_start TIMESTAMP,
      publish_end TIMESTAMP,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMP NOT NULL DEFAULT now(),
      updated_at TIMESTAMP NOT NULL DEFAULT now()
    )`,
  ],
  ["packages.video_hours", `ALTER TABLE packages ADD COLUMN IF NOT EXISTS video_hours REAL`],
  ["packages.course_duration_days", `ALTER TABLE packages ADD COLUMN IF NOT EXISTS course_duration_days INTEGER`],
  ["packages (tenant, slug) unique", `CREATE UNIQUE INDEX IF NOT EXISTS packages_tenant_slug_uidx ON packages (tenant_id, slug)`],
  [
    "package_courses table",
    `CREATE TABLE IF NOT EXISTS package_courses (
      id SERIAL PRIMARY KEY,
      package_id INTEGER NOT NULL,
      course_id INTEGER NOT NULL
    )`,
  ],
  [
    "package_courses (package, course) unique",
    `CREATE UNIQUE INDEX IF NOT EXISTS package_courses_package_course_uidx ON package_courses (package_id, course_id)`,
  ],
  [
    "orders table",
    `CREATE TABLE IF NOT EXISTS orders (
      id SERIAL PRIMARY KEY,
      tenant_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      package_id INTEGER NOT NULL,
      package_name TEXT NOT NULL,
      amount_paise INTEGER NOT NULL,
      currency TEXT NOT NULL DEFAULT 'INR',
      status TEXT NOT NULL DEFAULT 'created',
      razorpay_order_id TEXT NOT NULL,
      razorpay_payment_id TEXT,
      payment_method TEXT,
      failure_reason TEXT,
      access_expires_at TIMESTAMP,
      paid_at TIMESTAMP,
      email_sent_at TIMESTAMP,
      created_at TIMESTAMP NOT NULL DEFAULT now(),
      updated_at TIMESTAMP NOT NULL DEFAULT now()
    )`,
  ],
  ["orders razorpay order unique", `CREATE UNIQUE INDEX IF NOT EXISTS orders_razorpay_order_uidx ON orders (razorpay_order_id)`],
  ["orders razorpay payment unique", `CREATE UNIQUE INDEX IF NOT EXISTS orders_razorpay_payment_uidx ON orders (razorpay_payment_id)`],
  ["orders by user", `CREATE INDEX IF NOT EXISTS orders_user_idx ON orders (user_id)`],
  ["orders by tenant + status", `CREATE INDEX IF NOT EXISTS orders_tenant_status_idx ON orders (tenant_id, status)`],
  ["enrollments.access_expires_at", `ALTER TABLE enrollments ADD COLUMN IF NOT EXISTS access_expires_at TIMESTAMP`],
  [
    "email_verifications table (checkout email links)",
    `CREATE TABLE IF NOT EXISTS email_verifications (
      id SERIAL PRIMARY KEY,
      email TEXT NOT NULL,
      token_hash TEXT NOT NULL,
      expires_at TIMESTAMP NOT NULL,
      used_at TIMESTAMP,
      created_at TIMESTAMP NOT NULL DEFAULT now()
    )`,
  ],
  ["email_verifications token unique", `CREATE UNIQUE INDEX IF NOT EXISTS email_verifications_token_uidx ON email_verifications (token_hash)`],
  ["email_verifications by email", `CREATE INDEX IF NOT EXISTS email_verifications_email_idx ON email_verifications (email, created_at)`],
];

const client = await pool.connect();
try {
  const { rows: base } = await client.query(`SELECT to_regclass('public.enrollments') AS t`);
  if (!base[0].t) throw new Error("No enrollments table: this doesn't look like the LMS database. Nothing was changed.");

  await client.query("BEGIN");
  for (const [label, sql] of steps) {
    await client.query(sql);
    console.log(`  ✓ ${label}`);
  }

  // Checkout unlocks courses with "insert ... on conflict (user_id, course_id)", which needs this unique index.
  const { rows: idx } = await client.query(
    `SELECT 1 FROM pg_indexes WHERE tablename = 'enrollments' AND indexname = 'enrollments_user_course_uidx'`,
  );
  if (!idx.length) {
    const { rows: dups } = await client.query(
      `SELECT count(*)::int AS n FROM (SELECT 1 FROM enrollments GROUP BY user_id, course_id HAVING count(*) > 1) d`,
    );
    if (dups[0].n > 0) {
      throw new Error(
        `enrollments has ${dups[0].n} student/course pairs enrolled more than once. Remove the duplicates, then run this again. Nothing was changed.`,
      );
    }
    await client.query(`CREATE UNIQUE INDEX enrollments_user_course_uidx ON enrollments (user_id, course_id)`);
    console.log("  ✓ enrollments (user, course) unique");
  } else {
    console.log("  ✓ enrollments (user, course) unique (already there)");
  }

  // Backfill: access end dates from orders paid before enrollments.access_expires_at existed.
  const backfill = await client.query(`
    UPDATE enrollments e
       SET access_expires_at = x.max_expiry
      FROM (
        SELECT o.user_id, pc.course_id,
               CASE WHEN bool_or(o.access_expires_at IS NULL) THEN NULL ELSE max(o.access_expires_at) END AS max_expiry
          FROM orders o JOIN package_courses pc ON pc.package_id = o.package_id
         WHERE o.status = 'paid'
         GROUP BY o.user_id, pc.course_id
      ) x
     WHERE e.user_id = x.user_id AND e.course_id = x.course_id
       AND e.access_expires_at IS NULL AND x.max_expiry IS NOT NULL`);
  console.log(`  ✓ access end dates backfilled: ${backfill.rowCount} enrollment(s)`);

  await client.query("COMMIT");
  console.log("Checkout database is ready.");
} catch (err) {
  await client.query("ROLLBACK").catch(() => {});
  console.error("Migration failed, nothing was changed:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
