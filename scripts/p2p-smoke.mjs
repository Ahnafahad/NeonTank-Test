// End-to-end P2P smoke test: a 1v1 match, then a 2v2 match with 4 browser contexts. Needs `npm run dev` on :3000 and internet (PeerJS cloud signaling).
// Host opens Play a Friend -> Host; guest opens the invite link with simulated lag/jitter/loss.
// Checks: both reach 'playing', guest's own tank moves immediately (prediction), and the
// host-side sim sees the guest's tank move too.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const newCtx = async () => {
  const ctx = await browser.newContext();
  await ctx.addInitScript(() => { try { localStorage.setItem('ntd.introDone', '1'); localStorage.setItem('ntd.controlsSeen', '1'); } catch { /* blocked */ } });
  return ctx;
};
const playing = () => window.__game && window.__game.state === 'playing';

async function oneVOne() {
  // Separate contexts so neither page is treated as a background tab (rAF keeps running)
  const [ctxA, ctxB] = [await newCtx(), await newCtx()];
  const [A, B] = [await ctxA.newPage(), await ctxB.newPage()];
  const errors = [];
  for (const [name, p] of [['host', A], ['guest', B]]) {
    p.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  }

  // Host creates a room and reads the code
  await A.goto(BASE);
  await A.getByRole('button', { name: /Play a Friend/ }).click();
  await A.getByRole('button', { name: /HOST/ }).click();
  const codeEl = A.getByTestId('room-code');
  await codeEl.waitFor({ timeout: 30_000 });
  const code = (await codeEl.textContent()).trim();
  assert.match(code, /^[A-HJ-NP-Z2-9]{7}$/, `room code: ${code}`);
  console.log('room code', code);

  // Guest joins through the invite link on a bad network
  await B.goto(`${BASE}/?join=${code}&lag=120&jitter=20&loss=3`);

  await Promise.all([
    A.waitForFunction(playing, null, { timeout: 90_000 }),
    B.waitForFunction(playing, null, { timeout: 90_000 }),
  ]);
  console.log('both playing');

  // Trace guest's own tank per frame + the moment the key goes down
  await B.evaluate(() => {
    window.__trace = [];
    window.__t0 = 0;
    window.addEventListener('keydown', (e) => { if (e.code === 'KeyD' && !window.__t0) window.__t0 = performance.now(); }, true);
    const f = () => { window.__trace.push([performance.now(), window.__game.p2.pos.x]); requestAnimationFrame(f); };
    requestAnimationFrame(f);
  });
  await B.waitForTimeout(500); // let a couple of snapshots land
  const hostX0 = await A.evaluate(() => window.__game.p2.pos.x);
  const guestX0 = await B.evaluate(() => window.__game.p2.pos.x);

  await B.keyboard.down('KeyD');
  await B.waitForTimeout(1000);
  await B.keyboard.up('KeyD');
  await B.waitForTimeout(600); // let the last inputs reach the host and settle

  // Prediction: the guest's own tank starts moving within 100 ms of the keydown
  const { firstMoveMs } = await B.evaluate((x0) => {
    const hit = window.__trace.find(([t, x]) => t >= window.__t0 && x > x0 + 0.5);
    return { firstMoveMs: hit ? hit[0] - window.__t0 : null };
  }, guestX0);
  assert.ok(firstMoveMs !== null && firstMoveMs < 100, `guest own tank moved after ${firstMoveMs} ms (want < 100)`);

  // Authority: the host sim moved the guest's tank (inputs got through the lossy link)
  const hostX1 = await A.evaluate(() => window.__game.p2.pos.x);
  assert.ok(hostX1 - hostX0 > 20, `host-side guest tank moved ${hostX1 - hostX0}px (want > 20)`);

  // Reconciliation: both sides agree afterwards
  const guestX1 = await B.evaluate(() => window.__game.p2.pos.x);
  assert.ok(Math.abs(hostX1 - guestX1) < 10, `host ${hostX1} vs guest ${guestX1} diverged`);

  assert.deepEqual(errors, [], `page errors: ${errors.join(' | ')}`);
  console.log(`1v1: first move ${firstMoveMs.toFixed(0)} ms, host moved ${(hostX1 - hostX0).toFixed(0)} px`);
  await Promise.all([ctxA.close(), ctxB.close()]);
}

// 2v2: host + 3 guests, each its own context; one guest on a bad network.
async function twoVTwo() {
  const ctxs = await Promise.all([0, 1, 2, 3].map(newCtx));
  const pages = await Promise.all(ctxs.map((c) => c.newPage()));
  const errors = [];
  pages.forEach((p, i) => p.on('pageerror', (e) => errors.push(`p${i}: ${e.message}`)));
  const [H, ...G] = pages;

  await H.goto(BASE);
  await H.getByRole('button', { name: /Play a Friend/ }).click();
  await H.getByTestId('format-2v2').click();
  await H.getByRole('button', { name: /HOST/ }).click();
  const codeEl = H.getByTestId('room-code');
  await codeEl.waitFor({ timeout: 30_000 });
  const code = (await codeEl.textContent()).trim();
  console.log('2v2 room code', code);

  const nets = ['', '', '&lag=120&jitter=20&loss=3'];
  await Promise.all(G.map((p, i) => p.goto(`${BASE}/?join=${code}${nets[i]}`)));
  await Promise.all(pages.map((p) => p.waitForFunction(playing, null, { timeout: 90_000 })));
  console.log('2v2: all 4 playing');
  await H.waitForTimeout(1500); // countdown + a few snapshots

  // every guest drives its own tank: it moves on keypress (prediction) and the host's sim moves it too
  for (const [i, p] of G.entries()) {
    const slot = await p.evaluate(() => window.__game.getMyTank().id - 1);
    assert.ok(slot >= 1 && slot <= 3, `guest ${i} slot ${slot}`);
    const key = slot >= 2 ? 'KeyA' : 'KeyD'; // team B starts on the right: drive toward the middle
    const dir = slot >= 2 ? -1 : 1;
    const hostX0 = await H.evaluate((s) => window.__game.getTank(s).pos.x, slot);
    const mine0 = await p.evaluate(() => window.__game.getMyTank().pos.x);
    await p.keyboard.down(key);
    await p.waitForTimeout(300);
    const mine1 = await p.evaluate(() => window.__game.getMyTank().pos.x);
    await p.waitForTimeout(500);
    await p.keyboard.up(key);
    await p.waitForTimeout(600);
    const hostX1 = await H.evaluate((s) => window.__game.getTank(s).pos.x, slot);
    assert.ok(dir * (mine1 - mine0) > 10, `guest slot ${slot}: own tank moved ${mine1 - mine0}px in 300 ms (prediction)`);
    assert.ok(dir * (hostX1 - hostX0) > 20, `guest slot ${slot}: host saw it move ${hostX1 - hostX0}px`);
    // the other guests see it too (interpolated), and all four tanks exist everywhere
    const seen = await Promise.all(G.filter((_, j) => j !== i).map((q) => q.evaluate((s) => window.__game.getTank(s).pos.x, slot)));
    for (const x of seen) assert.ok(Math.abs(x - hostX1) < 40, `slot ${slot}: a peer sees x=${x}, host x=${hostX1}`);
    console.log(`2v2 slot ${slot}: predicted ${(mine1 - mine0).toFixed(0)} px in 300 ms, host moved ${(hostX1 - hostX0).toFixed(0)} px`);
  }
  assert.deepEqual(errors, [], `page errors: ${errors.join(' | ')}`);
  await Promise.all(ctxs.map((c) => c.close()));
}

let failed = false;
try {
  await oneVOne();
  await twoVTwo();
  console.log('p2p smoke OK');
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
