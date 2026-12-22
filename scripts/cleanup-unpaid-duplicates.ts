/**
 * One-time cleanup: removes old "not completed" orders (status created or failed) when the SAME buyer
 * later paid for the SAME package, so the Transactions list shows only the completed purchase.
 *
 * It only ever deletes unpaid rows that were created BEFORE that buyer's paid order.
 * Paid and refunded orders, other packages and buyers who never paid are never touched.
 * Safe to re-run. By default it only SHOWS what it would delete; add --apply to delete.
 *
 * Run (needs DATABASE_URL):
 *   npx tsx scripts/cleanup-unpaid-duplicates.ts           (preview)
 *   npx tsx scripts/cleanup-unpaid-duplicates.ts --apply   (delete)
 */
import "dotenv/config";
import pg from "pg";

const APPLY = process.argv.includes("--apply");

const MATCH = `
  from orders o
  where o.status in ('created', 'failed')
    and exists (
      select 1 from orders p
      where p.user_id = o.user_id and p.package_id = o.package_id and p.tenant_id = o.tenant_id
        and p.status = 'paid' and p.id <> o.id and p.created_at > o.created_at
    )`;

async function main() {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const rows = await client.query(
      `select o.id, o.user_id, o.package_name, o.status, o.amount_paise / 100 as amount, o.created_at ${MATCH} order by o.id`,
    );
    console.table(rows.rows);
    console.log(`${rows.rowCount} unpaid duplicate order(s) found.`);
    if (!APPLY) {
      console.log("Preview only. Run again with --apply to delete them.");
      return;
    }
    const del = await client.query(`delete from orders where id in (select o.id ${MATCH})`);
    console.log(`Deleted ${del.rowCount} order(s).`);
  } finally {
    await client.end();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
