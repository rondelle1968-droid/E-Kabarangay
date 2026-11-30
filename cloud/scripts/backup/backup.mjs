// Command-line backup.
//   node scripts/backup/backup.mjs full          full database backup
//   node scripts/backup/backup.mjs incremental   changes since the last backup (used by the Mon-Sat 5:00 PM task)
import { runFullBackup, runIncrementalBackup, log } from './backup-lib.mjs';

const mode = (process.argv[2] || '').toLowerCase();
const trigger = process.argv[3] || (mode === 'incremental' ? 'scheduled' : 'manual');

try {
  if (mode === 'full') await runFullBackup({ trigger });
  else if (mode === 'incremental') await runIncrementalBackup({ trigger });
  else {
    console.error('Usage: node scripts/backup/backup.mjs full|incremental');
    process.exit(2);
  }
} catch (e) {
  await log(`${mode.toUpperCase()} backup FAILED (${trigger}): ${e && e.message ? e.message : e}`);
  process.exit(1);
}
