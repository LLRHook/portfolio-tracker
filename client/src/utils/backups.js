import { api } from '../api';

export async function downloadBackup({ forReset = false } = {}) {
  const blob = await api.exportBackup();
  if (forReset && blob.size > 128 * 1024 * 1024) {
    throw new Error('This backup exceeds the restore limit. History has been kept.');
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `portfolio-backup-${new Date().toISOString().split('T')[0]}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export async function restartHistory() {
  if (!window.confirm('Download a backup before clearing positions and saved dates?')) return false;
  await downloadBackup({ forReset: true });
  if (!window.confirm('Verify that your backup is saved. Permanently remove all positions and dates now?')) return false;
  await api.deleteHoldings(true);
  return true;
}
