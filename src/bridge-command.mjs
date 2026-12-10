const quotePosix = value => "'" + value.replaceAll("'", "'\\''") + "'";
const quoteWindows = value => '"' + value.replace(/\\+$/, tail => tail + tail) + '"';

export function cacheBridgeCommand(cliPath, dataDir, platform = process.platform) {
  const args = [cliPath, '--cache-ls', ...(dataDir === undefined ? [] : ['--data-dir', dataDir])];
  const windows = platform === 'win32';
  if (windows && args.some(value => /[%!"\r\n]/.test(value))) {
    // cmd expands %variables% inside quotes and may enable delayed ! expansion.
    // Keep these path characters out of the command text entirely.
    const encoded = Buffer.from(JSON.stringify(args)).toString('base64');
    return `node -e "const a=JSON.parse(Buffer.from('${encoded}','base64'));process.argv.splice(1,0,...a);import(require('node:url').pathToFileURL(a[0]).href)"`;
  }
  const quote = windows ? quoteWindows : quotePosix;
  return `node ${quote(cliPath)} --cache-ls${dataDir === undefined ? '' : ' --data-dir ' + quote(dataDir)}`;
}
