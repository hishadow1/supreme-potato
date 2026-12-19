// Headless browser harness: loads a page, collects console errors, optionally runs a script, saves screenshots.
// Usage:
//   node tools/shot.mjs <url-path> [--out name] [--wait ms] [--w 1280 --h 720] [--mobile] [--eval "js"] [--frames n]
// Example: node tools/shot.mjs /index.html?autostart=training --wait 6000 --out training
// Starts tools/static-server on a free port automatically (unless --base is given). Prints console errors and exits 1 on errors.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createStaticHandler } from './static-server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : def; };
const flag = (name) => args.includes('--' + name);
const urlPath = args.find((a, i) => !a.startsWith('--') && (i === 0 || !args[i - 1].startsWith('--'))) || '/index.html';
const outName = opt('out', 'shot');
const wait = Number(opt('wait', 4000));
const width = Number(opt('w', flag('mobile') ? 844 : 1280));
const height = Number(opt('h', flag('mobile') ? 390 : 720));
const evalJs = opt('eval', null);
const shots = Number(opt('shots', 1));
const shotGap = Number(opt('gap', 1000));
const outDir = path.join(here, 'shots');
fs.mkdirSync(outDir, { recursive: true });

let server = null;
let base = opt('base', null);
if (!base) {
  server = http.createServer(createStaticHandler(path.resolve(here, '..')));
  await new Promise((r) => server.listen(0, r));
  base = `http://localhost:${server.address().port}`;
}

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH || '/usr/local/bin/google-chrome',
  headless: 'new',
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'],
});
const page = await browser.newPage();
await page.setViewport({ width, height, deviceScaleFactor: 1, isMobile: flag('mobile'), hasTouch: flag('mobile') });
const errors = [];
const logs = [];
page.on('console', (m) => {
  const t = m.type();
  const text = m.text();
  if (t === 'error' && text.startsWith('Failed to load resource')) return; // reported with its URL below
  if (t === 'error') errors.push(text);
  else if (t === 'warning' || flag('verbose')) logs.push(`[${t}] ${text}`);
});
page.on('pageerror', (e) => errors.push('PAGEERROR ' + (e.stack || e.message)));
page.on('response', (r) => { if (r.status() >= 400 && !r.url().includes('favicon') && !r.url().includes('/socket.io/')) errors.push(`HTTP ${r.status()} ${r.url()}`); });
page.on('requestfailed', (r) => { if (!r.url().includes('/socket.io/')) errors.push('REQFAIL ' + r.url()); });

await page.goto(base + urlPath, { waitUntil: 'load', timeout: 60000 });
await new Promise((r) => setTimeout(r, wait));
if (evalJs) {
  try {
    const res = await page.evaluate(evalJs);
    if (res !== undefined) console.log('eval:', typeof res === 'string' ? res : JSON.stringify(res));
  } catch (e) { errors.push('EVAL ' + e.message); }
  await new Promise((r) => setTimeout(r, Number(opt('after', 1500))));
}
for (let i = 0; i < shots; i++) {
  const file = path.join(outDir, shots > 1 ? `${outName}-${i}.png` : `${outName}.png`);
  await page.screenshot({ path: file });
  console.log('screenshot:', path.relative(process.cwd(), file));
  if (i < shots - 1) await new Promise((r) => setTimeout(r, shotGap));
}
for (const l of logs.slice(0, 40)) console.log(l);
if (errors.length) { console.log(`CONSOLE ERRORS (${errors.length}):`); for (const e of errors.slice(0, 30)) console.log('  ' + e); }
else console.log('no console errors');
await browser.close();
if (server) server.close();
process.exit(errors.length ? 1 : 0);
