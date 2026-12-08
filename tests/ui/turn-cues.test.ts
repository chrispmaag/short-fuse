// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PendingChoice } from '../../src/engine/types';
import { mountGame, TURN_BANNER_MS, type GameController } from '../../src/ui/game';
import { isMyMove } from '../../src/ui/format';
import { FakeSession, makeView, q } from './fixtures';

let root: HTMLElement;
let game: GameController | null = null;
const callbacks = { backToLobby: vi.fn() };

beforeEach(() => {
  document.body.innerHTML = '';
  document.title = 'Short Fuse';
  root = document.createElement('div');
  document.body.appendChild(root);
});
afterEach(() => {
  game?.dispose();
  game = null;
  vi.useRealTimers();
});

const mount = (s: FakeSession) => (game = mountGame(root, s, callbacks));
const mine = () => makeView({ current: 0 });
const theirs = () => makeView({ current: 1 });

describe('your-move cues', () => {
  it('isMyMove: my turn, or a pending choice addressed to me; never when over', () => {
    expect(isMyMove(mine())).toBe(true);
    expect(isMyMove(theirs())).toBe(false);
    const p: PendingChoice = { kind: 'scannerCut', chooser: 0, actor: 1, options: [], value: 3 };
    expect(isMyMove(makeView({ current: 1, pending: { ...p, options: [] } }))).toBe(true);
    expect(isMyMove(makeView({ current: 0, pending: { ...p, chooser: 1, actor: 0 } }))).toBe(false);
    expect(isMyMove(makeView({ current: 0, phase: 'over', outcome: { result: 'win' } }))).toBe(false);
  });

  it('on my move: HUD glows, YOUR MOVE pill shows, my stands are marked acting', () => {
    const s = new FakeSession(mine());
    mount(s);
    expect(q(root, 'hud')!.classList.contains('is-mine')).toBe(true);
    expect(q(root, 'your-move-pill')).not.toBeNull();
    expect(q(root, 'turn-indicator')!.getAttribute('data-mine')).toBe('true');
    expect(q(root, 'seat-0')!.classList.contains('is-acting')).toBe(true);
    expect(q(root, 'table')!.getAttribute('data-my-move')).toBe('true');
  });

  it("on the teammate's move: none of the your-move cues", () => {
    const s = new FakeSession(theirs());
    mount(s);
    expect(q(root, 'hud')!.classList.contains('is-mine')).toBe(false);
    expect(q(root, 'your-move-pill')).toBeNull();
    expect(q(root, 'seat-0')!.classList.contains('is-acting')).toBe(false);
    expect(q(root, 'your-turn-banner')).toBeNull();
  });

  it('pops a "Your turn" banner only when the move passes to me, then it fades away', () => {
    vi.useFakeTimers();
    const s = new FakeSession(theirs());
    mount(s);
    expect(q(root, 'your-turn-banner')).toBeNull();
    s.emit(mine());
    expect(q(root, 'your-turn-banner')?.textContent).toBe('Your turn');
    vi.advanceTimersByTime(TURN_BANNER_MS + 10);
    expect(q(root, 'your-turn-banner')).toBeNull();
    // Still my move on the next update (e.g. after using an anytime card): no second pop-up.
    s.emit(makeView({ current: 0, turn: 3, mistakes: 0 }));
    expect(q(root, 'your-turn-banner')).toBeNull();
  });

  it('a pending choice addressed to me pops "Your decision"', () => {
    const s = new FakeSession(theirs());
    mount(s);
    s.emit(
      makeView({
        current: 1,
        pending: { kind: 'scannerCut', chooser: 0, actor: 1, options: [{ player: 0, stand: 0, slot: 0 }, { player: 0, stand: 0, slot: 1 }], value: 1 },
      }),
    );
    expect(q(root, 'your-turn-banner')?.textContent).toBe('Your decision');
  });

  it('marks the browser tab title on my move and restores it otherwise and on dispose', () => {
    const s = new FakeSession(theirs());
    mount(s);
    expect(document.title).toBe('Short Fuse');
    s.emit(mine());
    expect(document.title).toBe('● Your turn · Short Fuse');
    s.emit(theirs());
    expect(document.title).toBe('Short Fuse');
    s.emit(mine());
    game!.dispose();
    game = null;
    expect(document.title).toBe('Short Fuse');
  });
});
