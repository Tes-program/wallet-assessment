import { Client } from 'pg';
import { loadConfig } from './config';
import { reconcile } from './reconciliation/reconcile';

/** Prints a JSON report. Exit code: 0 consistent, 2 discrepancies found, 1 could not run. */
async function main() {
  const client = new Client({ connectionString: loadConfig().databaseUrl });
  await client.connect();
  try {
    const report = await reconcile(client);
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.status === 'ok' ? 0 : 2;
  } finally {
    await client.end();
  }
}
main().catch((err) => {
  console.error(`Reconciliation failed: ${err.message}`);
  process.exit(1);
});
