// End-to-end P2P smoke test. Needs `npm run dev` on :3000 and internet (PeerJS cloud signaling).
// Host opens Play a Friend -> Host; guest opens the invite link with simulated lag/jitter/loss.
// Checks: both reach 'playing', guest's own tank moves immediately (prediction), and the
// host-side sim sees the guest's tank move too.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
let failed = false;

try {
  // Separate contexts so neither page is treated as a background tab (rAF keeps running)
  const [ctxA, ctxB] = [await browser.newContext(), await browser.newContext()];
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

  const playing = () => window.__game && window.__game.state === 'playing';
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
  console.log(`first move ${firstMoveMs.toFixed(0)} ms, host moved ${(hostX1 - hostX0).toFixed(0)} px`);
  console.log('p2p smoke OK');
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
