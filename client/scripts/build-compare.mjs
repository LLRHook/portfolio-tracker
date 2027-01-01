// Two self-contained scripts. The worker uses the same parser as saved
// imports. No dependency, font, script or stylesheet is loaded at runtime.
import { build } from 'vite';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const src = file => fileURLToPath(new URL('../src/compare/' + file, import.meta.url));
async function bundle(file) {
  const result = await build({
    configFile: false, publicDir: false, logLevel: 'warn',
    build: {
      write: false, minify: true,
      lib: { entry: src(file), formats: ['iife'], name: 'Snapshot' },
    },
  });
  const chunks = [result].flat().flatMap(item => item.output);
  if (chunks.length !== 1 || chunks[0].type !== 'chunk') throw new Error('Expected one inline script');
  return chunks[0].code.replace(/<\/script/gi, '<\\/script');
}
const html = await readFile(src('template.html'), 'utf8');
const style = await readFile(src('style.css'), 'utf8');
const worker = await bundle('reader.js');
const main = await bundle('main.js');
const output = html.replace('__STYLE__', () => style)
  .replace('__WORKER__', () => worker)
  .replace('__MAIN__', () => main);
const destination = new URL('../public/', import.meta.url);
await mkdir(destination, { recursive: true });
await writeFile(new URL('compare.html', destination), output);
