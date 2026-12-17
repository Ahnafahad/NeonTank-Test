// Perf check: Practice vs AI for ~10 s per profile, reports avg fps and p95 frame time.
// Needs a server on :3000 (npm run dev or npm start). CHROMIUM_PATH overrides the browser.
// Targets: >= 55 fps avg unthrottled at 1280x800. The throttled (4x CPU, 844x390 phone) number is reported, not asserted.
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
const SECONDS = Number(process.env.PERF_SECONDS ?? 10);
const exe = process.env.CHROMIUM_PATH ?? (process.env.CI ? undefined : '/opt/pw-browsers/chromium');
const browser = await chromium.launch(exe ? { executablePath: exe } : {});

async function run(label, viewport, throttle) {
  const ctx = await browser.newContext({ viewport, hasTouch: viewport.width < 900, isMobile: viewport.width < 900 });
  await ctx.addInitScript(() => { localStorage.setItem('ntd.introDone', '1'); localStorage.setItem('ntd.controlsSeen', '1'); });
  const page = await ctx.newPage();
  if (throttle > 1) await (await ctx.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: throttle });
  await page.goto(BASE);
  await page.getByRole('button', { name: /Practice vs AI/ }).click();
  await page.getByRole('button', { name: /Medium/ }).click();
  await page.waitForFunction(() => window.__game?.state === 'playing');
  await page.waitForTimeout(4000); // past the round countdown
  const { frames, work } = await page.evaluate((ms) => new Promise((res) => {
    // rAF is vsync-capped, so also time the game's own CPU work per frame (update ticks + draw)
    const g = window.__game; const w = []; let acc = 0;
    for (const k of ['update', 'draw']) { const f = g[k].bind(g); g[k] = (...a) => { const t0 = performance.now(); f(...a); acc += performance.now() - t0; }; }
    const t = []; let last = performance.now(); const end = last + ms;
    const tick = (n) => { t.push(n - last); w.push(acc); acc = 0; last = n; n < end ? requestAnimationFrame(tick) : res({ frames: t, work: w }); };
    requestAnimationFrame(tick);
  }), SECONDS * 1000);
  await ctx.close();
  frames.shift(); work.shift();
  const ws = [...work].sort((a, b) => a - b);
  const sorted = [...frames].sort((a, b) => a - b);
  const total = frames.reduce((a, b) => a + b, 0);
  const fps = (frames.length / total) * 1000;
  const p95 = sorted[Math.floor(sorted.length * 0.95)];
  console.log(`${label}: avg ${fps.toFixed(1)} fps, p95 frame ${p95.toFixed(1)} ms, worst ${sorted.at(-1).toFixed(1)} ms (${frames.length} frames); game CPU/frame avg ${(work.reduce((a, b) => a + b, 0) / work.length).toFixed(2)} ms, p95 ${ws[Math.floor(ws.length * 0.95)].toFixed(2)} ms`);
  return fps;
}

const fps = await run('desktop 1280x800, no throttle', { width: 1280, height: 800 }, 1);
await run('phone 844x390, CPU 4x throttle', { width: 844, height: 390 }, 4);
await browser.close();
if (fps < 55) console.log('NOTE: below the 55 fps unthrottled target (headless software rendering can be slower than a real GPU).');
