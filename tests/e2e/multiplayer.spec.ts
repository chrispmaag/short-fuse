import { test, expect, type Page } from '@playwright/test';
import { playToEnd, viewOf } from './helpers';

/** Expected stands per seat (user's rule): 2p 2/2; 3p captain 2, others 1; 4–5p 1 each. */
function expectedStands(players: number, isCaptain: boolean): number {
  if (players === 2) return 2;
  if (players === 3) return isCaptain ? 2 : 1;
  return 1;
}

async function lobby(page: Page, query: string, name: string, preset: string, players: number): Promise<void> {
  await page.goto(`/?debug=1${query}`);
  await page.getByTestId('name-input').fill(name);
  await page.getByTestId(`preset-${preset}`).click();
  await page.getByTestId(`players-${players}`).click();
}

for (const players of [3, 4, 5]) {
  test(`vs AI: a ${players}-player Standard game deals the right stands and plays to the end`, async ({ page }) => {
    test.setTimeout(240_000); // several AI seats, each pausing between moves
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await lobby(page, `&seed=${600 + players}`, 'Fay', 'standard', players);
    await page.getByTestId('play-ai').click();
    await expect(page.getByTestId('phase')).toHaveAttribute('data-phase', /setup|play/);

    const v = (await viewOf(page))!;
    expect(v.playerCount).toBe(players);
    expect(v.mistakeLimit).toBe(players);
    expect(v.equipment.length).toBe(players);
    for (const seat of v.seats) {
      expect(seat.stands.length, `seat ${seat.id} stands`).toBe(expectedStands(players, seat.id === v.captain));
      // Every seat is on screen, each stand rendered.
      await expect(page.getByTestId(`seat-${seat.id}`)).toBeVisible();
      for (let s = 0; s < seat.stands.length; s++) await expect(page.getByTestId(`wire-${seat.id}-${s}-0`)).toBeVisible();
      // I never see another seat's uncut wires.
      if (seat.id !== v.me) for (const st of seat.stands) for (const sl of st) if (!sl.cut) expect(sl.wire).toBeNull();
    }

    const result = await playToEnd([page], 150_000);
    await expect(page.getByTestId('outcome')).toHaveAttribute('data-result', result);
    expect(errors).toEqual([]);
  });
}

test('online: 3 humans + 1 AI seat (4 players) play a full game together', async ({ browser }) => {
  test.setTimeout(240_000);
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const host = await context.newPage();
  const g1 = await context.newPage();
  const g2 = await context.newPage();
  const errors: string[] = [];
  for (const p of [host, g1, g2]) p.on('pageerror', (e) => errors.push(e.message));

  await lobby(host, '&net=broadcast&seed=4321', 'Host', 'training', 4);
  await host.getByTestId('host-online').click();
  const share = host.getByTestId('share-link');
  await expect(share).toContainText('join=');
  const link = new URL((await share.textContent())!.match(/https?:\/\/\S+/)![0]);
  link.searchParams.set('debug', '1');

  for (const [page, name] of [[g1, 'Gia'], [g2, 'Hal']] as const) {
    await page.goto(link.toString());
    await page.getByTestId('name-input').fill(name);
    await page.getByTestId('join-btn').click();
    await expect(page.getByTestId('seat-count')).toBeVisible();
  }
  // Three humans seated: 3/4, not startable until the last seat is filled.
  await expect(host.getByTestId('seat-count')).toContainText('3/4');
  await expect(host.getByTestId('start-btn')).toBeDisabled();
  await host.getByTestId('seat-ai-3').click();
  await expect(host.getByTestId('seat-count')).toContainText('4/4');
  await expect(host.getByTestId('start-btn')).toBeEnabled();
  await host.getByTestId('start-btn').click();

  for (const p of [host, g1, g2]) await expect(p.getByTestId('phase')).toHaveAttribute('data-phase', /setup|play/);
  const views = await Promise.all([host, g1, g2].map(viewOf));
  expect(views.map((v) => v!.me).sort()).toEqual([0, 1, 2]);
  for (const v of views) {
    expect(v!.playerCount).toBe(4);
    for (const seat of v!.seats) expect(seat.stands.length).toBe(1);
  }

  // Chat reaches every human.
  await g2.getByTestId('chat-input').fill('three of us!');
  await g2.getByTestId('chat-send').click();
  for (const p of [host, g1]) await expect(p.getByTestId('chat-log')).toContainText('three of us!');

  const result = await playToEnd([host, g1, g2], 200_000);
  for (const p of [host, g1, g2]) await expect(p.getByTestId('outcome')).toHaveAttribute('data-result', result);
  expect(errors).toEqual([]);
  await context.close();
});
