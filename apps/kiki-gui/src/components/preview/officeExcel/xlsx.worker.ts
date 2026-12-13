import { XlsxError } from './xlsxArchive';
import { parseWorkbook, type WorkerResponse } from './xlsxWorkbook';

self.onmessage = (event: MessageEvent<ArrayBuffer>) => {
  let result: WorkerResponse;
  try {
    result = { workbook: parseWorkbook(event.data) };
  } catch (error) {
    result = { error: error instanceof XlsxError ? error.code : 'invalid' };
  }
  self.postMessage(result);
};
