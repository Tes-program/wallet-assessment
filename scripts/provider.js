// Controls the simulated notification provider: npm run provider -- down | up | status
require('dotenv/config');
const { Client } = require('pg');

async function main() {
  const command = process.argv[2] ?? 'status';
  if (!['down', 'up', 'status'].includes(command)) throw new Error('Usage: npm run provider -- down | up | status');
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  if (command !== 'status') await db.query('UPDATE sim_provider_control SET available = $1', [command === 'up']);
  const { rows } = await db.query(
    `SELECT (SELECT available FROM sim_provider_control) AS available,
            (SELECT count(*)::int FROM sim_provider_notifications) AS accepted`,
  );
  const jobs = await db.query('SELECT status, count(*)::int AS jobs FROM notification_jobs GROUP BY status ORDER BY status');
  const byStatus = jobs.rows.map((r) => `${r.status}=${r.jobs}`).join(' ') || 'none';
  console.log(`provider ${rows[0].available ? 'up' : 'DOWN'}; accepted=${rows[0].accepted}; jobs: ${byStatus}`);
  await db.end();
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
