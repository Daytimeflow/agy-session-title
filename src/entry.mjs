import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const comparable = path => process.platform === 'win32' ? path.toLowerCase() : path;

export function isMain(moduleUrl, entry = process.argv[1]) {
  if (!entry) return false;
  const modulePath = fileURLToPath(moduleUrl);
  try {
    return comparable(realpathSync(modulePath)) === comparable(realpathSync(entry));
  } catch {
    return comparable(resolve(modulePath)) === comparable(resolve(entry));
  }
}
