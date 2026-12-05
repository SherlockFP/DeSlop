import { cp, mkdir, rm, writeFile } from 'node:fs/promises';

const output = new URL('./dist/', import.meta.url);
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
for (const name of ['index.html', 'styles.css', 'app.js', 'audio-engine.js', 'i18n.js', 'ui.js']) {
  await cp(new URL(`./${name}`, import.meta.url), new URL(name, output));
}
await cp(new URL('./vendor/', import.meta.url), new URL('vendor/', output), { recursive: true });
await writeFile(new URL('_routes.json', output), JSON.stringify({ version: 1, include: ['/api/*'], exclude: [] }, null, 2));
console.log('Cloudflare Pages assets built in dist/');
