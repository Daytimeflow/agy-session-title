import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function isMain(moduleUrl, entry = process.argv[1]) {
  if (!entry) return false;
  const modulePath = fileURLToPath(moduleUrl);
  try {
    return realpathSync(modulePath) === realpathSync(entry);
  } catch {
    return resolve(modulePath) === resolve(entry);
  }
}
