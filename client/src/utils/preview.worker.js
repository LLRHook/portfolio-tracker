import { BackupFormatError } from '../../../server/legacy.js';
import { CsvInputError } from '../../../server/csv.js';
import { decodeFile, previewBackup, previewImport } from '../../../server/preview.js';

// One disposable worker per selection. Only the bounded review crosses back
// to the UI. Terminating it also cancels a large JSON parse immediately.
self.onmessage = async ({ data: { file, context, kind } }) => {
  try {
    const text = decodeFile(await file.arrayBuffer());
    const preview = kind === 'restore' ? previewBackup(text, context) : previewImport(text, context);
    self.postMessage({ preview });
  } catch (err) {
    const known = err instanceof BackupFormatError || err instanceof CsvInputError;
    self.postMessage({ error: known ? { message: err.message, code: err.code }
      : { message: 'Could not read the file. Choose a complete local copy.' } });
  }
};
