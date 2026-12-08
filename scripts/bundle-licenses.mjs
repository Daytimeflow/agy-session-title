import { readFile, readdir, writeFile } from 'node:fs/promises';

export async function writeBundleNotices(metafile, outputPath) {
  const packages = new Set();
  for (const path of Object.keys(metafile.inputs)) {
    const match = path.match(/^(.*node_modules\/(?:@[^/]+\/[^/]+|[^/]+))\//);
    if (match) packages.add(match[1]);
  }
  const notices = ['Third-party source included in the Session Title bundle.'];
  for (const path of [...packages].sort()) {
    const entries = await readdir(path);
    const texts = entries.filter(file => /^(?:license|licence|copying|notice)(?:[.-].*)?$/i.test(file));
    if (!texts.length) throw new Error(`No license or notice found for ${path}`);
    const { name, version } = JSON.parse(await readFile(`${path}/package.json`, 'utf8'));
    notices.push(`${name} ${version}`);
    for (const text of texts.sort()) notices.push(await readFile(`${path}/${text}`, 'utf8'));
  }
  await writeFile(outputPath, notices.join('\n\n---\n\n') + '\n');
}
