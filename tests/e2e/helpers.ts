import { expect, type Page } from '@playwright/test';
import type { Intent, PlayerView } from '../../src/engine/types';

/** Current view for this page's seat (needs ?debug=1). */
export async function viewOf(page: Page): Promise<PlayerView | null> {
  return page.evaluate(() => (window as any).__sf?.view?.() ?? null);
}

/** Asks the in-page AI (served by Vite) what this seat should do now. */
export async function suggest(page: Page): Promise<Intent | null> {
  return page.evaluate(async () => {
    const sf = (window as any).__sf;
    const view = sf?.view?.();
    if (!view) return null;
    // Served by the Vite dev server; paths in variables so tsc doesn't try to resolve them.
    const aiPath = '/src/engine/ai.ts';
    const rngPath = '/src/engine/rng.ts';
    const ai = await import(/* @vite-ignore */ aiPath);
    const rng = await import(/* @vite-ignore */ rngPath);
    return ai.decideAI(view, rng.makeRng(view.turn * 7919 + view.me));
  });
}

/** Performs an intent through the real UI (clicks only). */
export async function playByClicks(page: Page, intent: Intent): Promise<void> {
  const me = (await viewOf(page))!.me;
  switch (intent.type) {
    case 'setupInfo':
      await page.getByTestId(`wire-${me}-${intent.wire.stand}-${intent.wire.slot}`).click();
      break;
    case 'dualCut': {
      if (intent.targets.length === 2) await page.getByTestId('scanner-toggle').click();
      for (const t of intent.targets) await page.getByTestId(`wire-${t.player}-${t.stand}-${t.slot}`).click();
      await page.getByTestId(`cut-value-${intent.value}`).click();
      await page.getByTestId('confirm-cut').click();
      break;
    }
    case 'soloCut':
      await page.getByTestId(`action-solo-${intent.value}`).click();
      break;
    case 'revealReds':
      await page.getByTestId('action-reveal-reds').click();
      break;
    case 'choose':
      await page.getByTestId(`choose-${intent.option}`).click();
      break;
  }
}

/** True when it is this page's move (its turn, or a pending choice addressed to it). */
export function myMove(v: PlayerView | null): boolean {
  if (!v || v.phase === 'over') return false;
  if (v.pending) return v.pending.chooser === v.me;
  return v.current === v.me;
}

/**
 * Drives the given pages (one per human seat) until the game ends, choosing each
 * move with the in-page AI and performing it through clicks. Returns the outcome.
 */
export async function playToEnd(pages: Page[], timeoutMs = 100_000): Promise<'win' | 'lose'> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    let views = await Promise.all(pages.map(viewOf));
    const over = views.find((v) => v?.phase === 'over');
    if (over) return over.outcome!.result;
    const idx = views.findIndex(myMove);
    if (idx < 0) {
      await pages[0].waitForTimeout(100); // AI or network turn in flight
      continue;
    }
    const page = pages[idx];
    const before = views[idx]!;
    const intent = await suggest(page);
    expect(intent, 'AI suggestion for a human seat').not.toBeNull();
    await playByClicks(page, intent!);
    // Wait until the view changes (turn/phase/pending/log moved on).
    await expect
      .poll(async () => {
        const v = await viewOf(page);
        return v ? `${v.log.length}|${v.phase}|${v.pending ? 1 : 0}` : '';
      })
      .not.toBe(`${before.log.length}|${before.phase}|${before.pending ? 1 : 0}`);
    views = [];
  }
  throw new Error('game did not finish');
}
