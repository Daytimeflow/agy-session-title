const quote = value => `'${value.replaceAll("'", "'\\''")}'`;

export function cacheBridgeCommand(cliPath, dataDir) {
  const command = `node ${quote(cliPath)} --cache-ls`;
  return dataDir === undefined ? command : `${command} --data-dir ${quote(dataDir)}`;
}
