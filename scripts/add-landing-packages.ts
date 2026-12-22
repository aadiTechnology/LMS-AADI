/**
 * Adds the 5 packages shown on the landing page (same names, prices, original prices and link names).
 * SAFE for staging/live: it only ADDS packages whose link name (slug) does not exist yet. It never changes or
 * deletes an existing package, and it never touches payments or users. Safe to re-run.
 *
 * Each package needs a course to unlock. If a course with the same title already exists it is reused,
 * otherwise an EMPTY placeholder course is created: add the real modules/videos to it in the admin Courses page,
 * or open the package in Admin > Packages and attach another course.
 *
 * Run (needs DATABASE_URL in the environment): npx tsx scripts/add-landing-packages.ts
 */
import "dotenv/config";
import pg from "pg";

const TENANT_ID = Number(process.env.SEED_TENANT_ID || 1);

const PACKAGES = [
  { slug: "sql-fundamentals", name: "SQL Fundamentals & Query Writing", category: "Database", difficulty: "Beginner", days: 10, price: 799, original: 1499,
    desc: "Learn database concepts, write SQL queries and understand how to retrieve and manage data." },
  { slug: "agile-scrum", name: "Agile Methodology With Scrum", category: "Project Management", difficulty: "Beginner", days: 7, price: 999, original: 1499,
    desc: "Understand how software development teams plan projects, manage sprints and collaborate." },
  { slug: "power-bi-ai", name: "Data Analytics for Power BI with AI", category: "Data Analytics", difficulty: "Beginner", days: 15, price: 2499, original: 3000,
    desc: "Learn data visualization and create interactive dashboards using Power BI." },
  { slug: "python-data-analytics", name: "Python for Data Analytics", category: "Data Analytics", difficulty: "Beginner", days: 15, price: 2499, original: null,
    desc: "Learn Python libraries, clean datasets, automate tasks and analyse data." },
  { slug: "data-analytics-ai", name: "Data Analytics With AI", category: "Data Analytics", difficulty: "Intermediate", days: 30, price: 4999, original: null,
    desc: "Build your analytics foundation with Excel, SQL and Power BI." },
];

const ACCESS_DAYS = 30; // how long a buyer keeps LMS access after paying; change per package in the admin page if needed

async function main() {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const admin = await client.query("select id from users where tenant_id = $1 and role = 'admin' order by id limit 1", [TENANT_ID]);
    if (!admin.rows[0]) throw new Error(`No admin user in tenant ${TENANT_ID}.`);
    const adminId: number = admin.rows[0].id;
    const maxSort = await client.query("select coalesce(max(sort_order), -1) as m from packages where tenant_id = $1", [TENANT_ID]);
    let sort: number = Number(maxSort.rows[0].m) + 1;

    await client.query("begin");
    for (const p of PACKAGES) {
      const exists = await client.query("select id from packages where tenant_id = $1 and slug = $2", [TENANT_ID, p.slug]);
      if (exists.rows[0]) { console.log(`skip   ${p.slug} (already exists, left unchanged)`); continue; }

      let course = await client.query("select id from courses where tenant_id = $1 and title = $2 order by id limit 1", [TENANT_ID, p.name]);
      if (!course.rows[0]) {
        course = await client.query(
          `insert into courses (title, description, category, difficulty, duration, tenant_id, created_by)
           values ($1, $2, $3, $4, $5, $6, $7) returning id`,
          [p.name, p.desc, p.category, p.difficulty, p.days, TENANT_ID, adminId],
        );
        console.log(`       created empty course "${p.name}"`);
      }
      const pkg = await client.query(
        `insert into packages (tenant_id, name, slug, description, price_paise, original_price_paise, access_days, features, sort_order)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
        [TENANT_ID, p.name, p.slug, p.desc, p.price * 100, p.original ? p.original * 100 : null, ACCESS_DAYS, JSON.stringify([]), sort++],
      );
      await client.query("insert into package_courses (package_id, course_id) values ($1, $2) on conflict do nothing", [pkg.rows[0].id, course.rows[0].id]);
      console.log(`added  ${p.slug}  ₹${p.price}`);
    }
    await client.query("commit");
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    await client.end();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
