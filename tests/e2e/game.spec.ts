import { test, expect, type Page } from '@playwright/test';
import { playToEnd, viewOf } from './helpers';

async function lobby(page: Page, query: string, name: string, preset: string): Promise<void> {
  await page.goto(`/?debug=1${query}`);
  await page.getByTestId('name-input').fill(name);
  await page.getByTestId(`preset-${preset}`).click();
}

test('vs AI teammate: a full Standard game played through the UI reaches an outcome', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await lobby(page, '&seed=4242', 'Ada', 'standard');
  await page.getByTestId('play-ai').click();
  await expect(page.getByTestId('phase')).toHaveAttribute('data-phase', /setup|play/);

  // My view never shows the teammate's uncut wires.
  const v = (await viewOf(page))!;
  for (const stand of v.seats[1].stands) for (const s of stand) if (!s.cut) expect(s.wire).toBeNull();

  const result = await playToEnd([page]);
  await expect(page.getByTestId('outcome')).toHaveAttribute('data-result', result);
  // The end screen reveals everything.
  const end = (await viewOf(page))!;
  expect(end.final).toBeTruthy();
  await expect(page.getByTestId('play-again')).toBeVisible();
  expect(errors).toEqual([]);
});

test('vs AI teammate: Training game, then Play again rotates the captain', async ({ page }) => {
  await lobby(page, '&seed=7', 'Bo', 'training');
  await page.getByTestId('play-ai').click();
  const first = (await viewOf(page))!;
  await playToEnd([page]);
  await page.getByTestId('play-again').click();
  await expect.poll(async () => (await viewOf(page))?.phase).not.toBe('over');
  const second = (await viewOf(page))!;
  expect(second.captain).toBe(((first.captain + 1) % 2) as 0 | 1);
});

test('losing: two wrong cuts set off the detonator in a 2-player game', async ({ page }) => {
  await lobby(page, '&seed=99', 'Cy', 'training');
  await page.getByTestId('play-ai').click();
  // Finish setup through the UI until it's my turn in play.
  await expect
    .poll(async () => {
      const v = await viewOf(page);
      if (v?.phase === 'setup' && v.current === v.me) {
        const st = v.seats[v.me].stands;
        for (let s = 0; s < st.length; s++)
          for (let i = 0; i < st[s].length; i++)
            if (st[s][i].wire?.color === 'blue') {
              await page.getByTestId(`wire-${v.me}-${s}-${i}`).click();
              return 'placed';
            }
      }
      return v ? `${v.phase}:${v.current}` : '';
    }, { timeout: 15000 })
    .toBe('play:0');

  // Use the full state (debug) to pick a deliberately wrong guess on each of my turns
  // until the detonator goes off (the AI could also slip, so count from the view).
  for (let n = 0; n < 2; n++) {
    await expect
      .poll(async () => {
        const v = await viewOf(page);
        return v?.phase === 'over' || v?.current === 0;
      }, { timeout: 15000 })
      .toBe(true);
    if ((await viewOf(page))!.phase === 'over') break;
    const before = (await viewOf(page))!.mistakes;
    const pick = await page.evaluate(() => {
      const st = (window as any).__sf.state();
      const mine = new Set<number>();
      for (const stand of st.players[0].stands)
        stand.wires.forEach((w: any, i: number) => { if (!stand.cut[i] && w.color === 'blue') mine.add(w.sort); });
      for (let s = 0; s < st.players[1].stands.length; s++) {
        const stand = st.players[1].stands[s];
        for (let i = 0; i < stand.wires.length; i++) {
          if (stand.cut[i] || stand.wires[i].color !== 'blue') continue;
          const wrong = [...mine].find((m) => m !== stand.wires[i].sort);
          if (wrong !== undefined) return { stand: s, slot: i, value: wrong };
        }
      }
      return null;
    });
    expect(pick).not.toBeNull();
    await page.getByTestId(`wire-1-${pick!.stand}-${pick!.slot}`).click();
    await page.getByTestId(`cut-value-${pick!.value}`).click();
    await page.getByTestId('confirm-cut').click();
    await expect(page.getByTestId('mistakes')).toHaveAttribute('data-mistakes', String(before + 1));
  }
  await expect(page.getByTestId('outcome')).toHaveAttribute('data-result', 'lose');
  expect((await viewOf(page))!.outcome).toEqual({ result: 'lose', reason: 'detonator' });
});

test('online: host and guest (BroadcastChannel) chat and play a full game together', async ({ browser }) => {
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const host = await context.newPage();
  const guest = await context.newPage();
  const errors: string[] = [];
  for (const p of [host, guest]) p.on('pageerror', (e) => errors.push(e.message));

  await lobby(host, '&net=broadcast&seed=2024', 'Host', 'standard');
  await host.getByTestId('host-online').click();
  const share = host.getByTestId('share-link');
  await expect(share).toContainText('join=');
  const link = (await share.textContent())!.match(/https?:\/\/\S+/)![0];
  const url = new URL(link);
  url.searchParams.set('debug', '1');
  await guest.goto(url.toString());
  await guest.getByTestId('name-input').fill('Guest');
  await guest.getByTestId('join-btn').click();

  await expect(host.getByTestId('start-btn')).toBeEnabled();
  await host.getByTestId('start-btn').click();
  await expect(guest.getByTestId('phase')).toHaveAttribute('data-phase', /setup|play/);

  // Chat round-trip.
  await guest.getByTestId('chat-input').fill('good luck!');
  await guest.getByTestId('chat-send').click();
  await expect(host.getByTestId('chat-log')).toContainText('good luck!');

  // Each seat sees only its own hand.
  const hv = (await viewOf(host))!;
  const gv = (await viewOf(guest))!;
  expect(hv.me).toBe(0);
  expect(gv.me).toBe(1);
  for (const stand of gv.seats[0].stands) for (const s of stand) if (!s.cut) expect(s.wire).toBeNull();

  const result = await playToEnd([host, guest]);
  await expect(host.getByTestId('outcome')).toHaveAttribute('data-result', result);
  await expect(guest.getByTestId('outcome')).toHaveAttribute('data-result', result);
  expect(errors).toEqual([]);
  await context.close();
});
