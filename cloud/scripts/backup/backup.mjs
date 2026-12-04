// Command-line backup.
//   node scripts/backup/backup.mjs full          full database backup
//   node scripts/backup/backup.mjs incremental   changes since the last backup (run now)
//   node scripts/backup/backup.mjs due [minutes] daily 5:00 PM PHT incremental, only if that slot is not
//                                                backed up yet; waits up to [minutes] (default 90) for the
//                                                internet. Used by Task Scheduler (5:00 PM, log-on, wake-up).
// Each run saves to C:\E-kabarangay_Backup\... AND Supabase Storage, and is recorded in Backup Logs.
import { runFullBackup, runIncrementalBackup, runDueIncremental, log } from './backup-lib.mjs';

const mode = (process.argv[2] || '').toLowerCase();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function due(maxMinutes) {
  const until = Date.now() + maxMinutes * 60 * 1000;
  let saidWaiting = false;
  for (;;) {
    const r = await runDueIncremental({ source: 'task-scheduler' });
    if (r.status === 'not-due' || r.status === 'done') return 0;
    if (r.status === 'failed') return 1;
    if (r.status === 'offline' && !saidWaiting) {
      await log('Daily incremental backup is due; waiting for the internet connection (Task Scheduler)...');
      saidWaiting = true;
    }
    // offline, or another runner (the backup service) is busy with it: check again shortly
    if (Date.now() > until) {
      if (r.status === 'offline') await log('Still no internet; the backup service will run the daily incremental backup once the internet is back.');
      return r.status === 'busy' ? 0 : 1;
    }
    await sleep(60 * 1000);
  }
}

try {
  if (mode === 'full') await runFullBackup({ trigger: process.argv[3] || 'manual' });
  else if (mode === 'incremental') await runIncrementalBackup({ trigger: process.argv[3] || 'manual' });
  else if (mode === 'due') process.exitCode = await due(Number(process.argv[3]) || 90);
  else {
    console.error('Usage: node scripts/backup/backup.mjs full|incremental|due [minutes]');
    process.exit(2);
  }
} catch (e) {
  await log(`${mode.toUpperCase()} backup FAILED: ${e && e.message ? e.message : e}`);
  process.exit(1);
}
