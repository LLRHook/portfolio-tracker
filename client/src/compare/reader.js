import { CsvInputError } from '../../../server/csv.js';
import { decodeFile } from '../../../server/preview.js';
import { compareSnapshots } from './reconcile.js';

self.onmessage = event => {
  try {
    const [a, b] = event.data.map(decodeFile);
    self.postMessage({ result: compareSnapshots(a, b) });
  } catch (err) {
    self.postMessage({ error: err instanceof CsvInputError ? err.message : 'Could not read both files. Choose them again.' });
  }
};
