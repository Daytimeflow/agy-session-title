import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { writeBundleNotices } from './bundle-licenses.mjs';

const output = new URL('../dist/', import.meta.url);
const { outputFiles, metafile } = await build({
  entryPoints: ['ui/src/main.ts', 'ui/src/styles.css'],
  outdir: 'dist',
  bundle: true,
  platform: 'browser',
  target: 'es2022',
  format: 'iife',
  minify: true,
  charset: 'ascii',
  legalComments: 'inline',
  metafile: true,
  write: false,
});
const script = outputFiles.find(file => file.path.endsWith('.js')).text.replace(/<\/script/gi, '<\\/script');
const styles = outputFiles.find(file => file.path.endsWith('.css')).text.replace(/<\/style/gi, '<\\/style');
const digest = value => createHash('sha256').update(value).digest('base64');
const template = await readFile(new URL('../ui/template.html', import.meta.url), 'utf8');
const replacements = { SCRIPT: script, STYLES: styles, SCRIPT_HASH: digest(script), STYLE_HASH: digest(styles) };
const html = template.replace(/\{\{(SCRIPT|STYLES|SCRIPT_HASH|STYLE_HASH)\}\}/g, (_, key) => replacements[key]);
const size = Buffer.byteLength(html);
if (size >= 10 * 1024 ** 2) throw new Error('MCP App exceeds the 10 MiB host limit.');
await mkdir(output, { recursive: true });
await writeFile(new URL('app.html', output), html);
await writeBundleNotices(metafile, new URL('UI_THIRD_PARTY_NOTICES.txt', output));
console.log(`Built dist/app.html (${size} bytes)`);
