import { isBuiltin } from 'node:module';
import { build } from 'esbuild';
import { writeBundleNotices } from './bundle-licenses.mjs';

const entries = ['server', 'hook', 'worker', 'cli'];
const { metafile } = await build({
  entryPoints: entries.map(name => `src/${name}.mjs`),
  outdir: 'dist',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  charset: 'utf8',
  legalComments: 'inline',
  metafile: true,
  banner: { js: "import { createRequire as _nodeRequire } from 'node:module'; const require = _nodeRequire(import.meta.url);" },
});
for (const [output, data] of Object.entries(metafile.outputs)) {
  const external = data.imports.find(dependency => dependency.external && !isBuiltin(dependency.path));
  if (external) throw new Error(`${output} has an unbundled dependency: ${external.path}`);
  console.log(`Built ${output} (${data.bytes} bytes)`);
}

await writeBundleNotices(metafile, 'dist/THIRD_PARTY_NOTICES.txt');
