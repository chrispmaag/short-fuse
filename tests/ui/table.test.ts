// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import type { PendingChoice, PlayerView } from '../../src/engine/types';
import { createUiState, type UiState } from '../../src/ui/state';
import { renderLog, renderTable } from '../../src/ui/table';
import { ADA, BOB, makeBobView, makeHandlers, makeOverView, makeSetupView, makeView, q } from './fixtures';

let root: HTMLElement;
beforeEach(() => {
  document.body.innerHTML = '';
  root = document.createElement('div');
  document.body.appendChild(root);
});

function render(view: PlayerView, ui: Partial<UiState> = {}) {
  const handlers = makeHandlers();
  renderTable(root, view, { ...createUiState(), ...ui }, handlers);
  return handlers;
}

const all = (sel: string) => [...root.querySelectorAll<HTMLElement>(sel)];

describe('table rendering', () => {
  it('renders every wire position with the required test ids and attributes', () => {
    render(makeView());
    for (const [p, hand] of [[0, ADA], [1, BOB]] as const) {
      hand.forEach((stand, s) =>
        stand.forEach((_, i) => {
          const el = q(root, `wire-${p}-${s}-${i}`);
          expect(el, `wire-${p}-${s}-${i}`).not.toBeNull();
          expect(['true', 'false']).toContain(el!.getAttribute('data-cut'));
        }),
      );
    }
    expect(all('[data-testid^="wire-"]')).toHaveLength(19);
    expect(q(root, 'wire-0-1-1')!.getAttribute('data-cut')).toBe('true');
    expect(q(root, 'wire-1-1-4')!.getAttribute('data-cut')).toBe('true');
    expect(q(root, 'wire-0-0-0')!.getAttribute('data-cut')).toBe('false');
  });

  it('shows my wires face-up, with color and value', () => {
    render(makeView());
    const blue = q(root, 'wire-0-0-2')!;
    expect(blue.getAttribute('data-color')).toBe('blue');
    expect(blue.getAttribute('data-value')).toBe('2');
    expect(blue.getAttribute('aria-label')).toContain('Your wire A3, blue 2');
    const yellow = q(root, 'wire-0-0-3')!;
    expect(yellow.getAttribute('data-color')).toBe('yellow');
    expect(yellow.getAttribute('data-value')).toBe('yellow');
    expect(yellow.textContent).toContain('Y'); // letter cue, not color alone
  });

  it('privacy: teammate hidden wires carry no color, value or digits', () => {
    render(makeView());
    let hidden = 0;
    BOB.forEach((stand, s) =>
      stand.forEach((_, i) => {
        if (s === 1 && i === 4) return; // cut
        const el = q(root, `wire-1-${s}-${i}`)!;
        hidden++;
        expect(el.hasAttribute('data-color')).toBe(false);
        expect(el.hasAttribute('data-value')).toBe(false);
        expect(el.textContent).not.toMatch(/[0-9YR]/);
        expect(el.getAttribute('aria-label')).toBe(`Teammate wire ${'AB'[s]}${i + 1}, hidden${s === 0 && i === 0 ? ', info token 1' : s === 1 && i === 1 ? ', info token 3' : ''}`);
        expect(el.className).toContain('w-hidden');
      }),
    );
    expect(hidden).toBe(9);
    // The cut teammate wire is face-up.
    expect(q(root, 'wire-1-1-4')!.getAttribute('data-value')).toBe('4');
  });

  it('draws info tokens next to their wires', () => {
    render(makeView());
    expect(q(root, 'info-1-1-1')!.getAttribute('data-value')).toBe('3');
    expect(q(root, 'info-1-0-0')!.textContent).toBe('1');
    expect(q(root, 'info-0-0-2')!.textContent).toBe('2');
  });

  it('has the HUD hooks: phase, turn indicator, detonator', () => {
    render(makeView());
    expect(q(root, 'phase')!.getAttribute('data-phase')).toBe('play');
    expect(q(root, 'turn-indicator')!.getAttribute('data-current')).toBe('0');
    expect(q(root, 'turn-indicator')!.textContent).toBe('Your turn');
    const m = q(root, 'mistakes')!;
    expect(m.getAttribute('data-mistakes')).toBe('1');
    expect(m.getAttribute('data-limit')).toBe('2');
    expect(m.textContent).toContain('Next mistake detonates');
    expect(root.querySelectorAll('.det-seg.is-lit')).toHaveLength(1);
  });

  it('shows captain, scanner state and the value track with markers', () => {
    const v = makeView({ validated: [1] });
    v.seats[1].scannerUsed = true;
    render(v);
    expect(q(root, 'captain-0')).not.toBeNull();
    expect(q(root, 'captain-1')).toBeNull();
    expect(q(root, 'scanner-0')!.getAttribute('data-used')).toBe('false');
    expect(q(root, 'scanner-1')!.getAttribute('data-used')).toBe('true');
    expect(q(root, 'track-1')!.getAttribute('data-validated')).toBe('true');
    expect(q(root, 'track-4')!.getAttribute('data-cut-count')).toBe('2');
    expect(q(root, 'marker-red-3.5')!.getAttribute('data-certain')).toBe('true');
    // Markers sit between their neighbours on the track.
    const order = all('[data-testid="value-track"] > li').map((li) => li.getAttribute('data-testid'));
    expect(order).toEqual(['track-1', 'track-2', 'marker-yellow-2.1', 'track-3', 'marker-yellow-3.1', 'marker-red-3.5', 'track-4']);
  });

  it('uncertain markers show "?"', () => {
    render(makeView({ markers: [{ color: 'red', sort: 2.5, certain: false }] }));
    const m = q(root, 'marker-red-2.5')!;
    expect(m.getAttribute('data-certain')).toBe('false');
    expect(m.textContent).toContain('?');
  });

  it('teammate on top, me at the bottom', () => {
    render(makeView());
    const seats = all('section.seat').map((s) => s.getAttribute('data-testid'));
    expect(seats).toEqual(['seat-1', 'seat-0']);
    render(makeBobView());
    expect(all('section.seat').map((s) => s.getAttribute('data-testid'))).toEqual(['seat-0', 'seat-1']);
  });

  it('on my turn: teammate uncut wires are clickable; mine are not until a target is chosen', () => {
    const hs = render(makeView());
    const target = q(root, 'wire-1-0-2') as HTMLButtonElement;
    expect(target.disabled).toBe(false);
    expect((q(root, 'wire-1-1-4') as HTMLButtonElement).disabled).toBe(true); // cut
    expect((q(root, 'wire-0-0-0') as HTMLButtonElement).disabled).toBe(true);
    target.click();
    expect(hs.clickWire).toHaveBeenCalledWith({ player: 1, stand: 0, slot: 2 });
    expect(q(root, 'value-picker')).toBeNull();
  });

  it('value picker lists only values I hold, and confirm needs a value', () => {
    render(makeView(), { targets: [{ player: 1, stand: 0, slot: 2 }] });
    const values = all('[data-testid^="cut-value-"]').map((b) => b.getAttribute('data-testid'));
    expect(values).toEqual(['cut-value-1', 'cut-value-2', 'cut-value-3', 'cut-value-4', 'cut-value-yellow']);
    expect((q(root, 'confirm-cut') as HTMLButtonElement).disabled).toBe(true);
    expect(q(root, 'cancel-cut')).not.toBeNull();
    // My own wires stay disabled: which one to reveal is asked after a hit (ownCut).
    expect((q(root, 'wire-0-0-3') as HTMLButtonElement).disabled).toBe(true);
    render(makeView(), { targets: [{ player: 1, stand: 0, slot: 2 }], value: 3 });
    expect((q(root, 'confirm-cut') as HTMLButtonElement).disabled).toBe(false);
    expect(q(root, 'confirm-cut')!.textContent).toBe('Cut A3 as 3');
    expect(q(root, 'cut-value-3')!.getAttribute('aria-pressed')).toBe('true');
  });

  it('with the scanner on, confirm needs two targets', () => {
    render(makeView(), { detector: 'scanner', targets: [{ player: 1, stand: 0, slot: 2 }], value: 2 });
    expect(q(root, 'detector-scanner')!.getAttribute('aria-pressed')).toBe('true');
    expect(q(root, 'scanner-toggle')!.getAttribute('data-on')).toBe('true');
    expect((q(root, 'confirm-cut') as HTMLButtonElement).disabled).toBe(true);
    render(makeView(), { detector: 'scanner', targets: [{ player: 1, stand: 0, slot: 2 }, { player: 1, stand: 0, slot: 3 }], value: 2 });
    expect((q(root, 'confirm-cut') as HTMLButtonElement).disabled).toBe(false);
    expect(q(root, 'confirm-cut')!.textContent).toBe('Dual Scanner A3 + A4 for 2');
  });

  it('scanner toggle is hidden once my scanner is used', () => {
    const v = makeView();
    v.seats[0].scannerUsed = true;
    render(v);
    expect(q(root, 'scanner-toggle')).toBeNull();
    expect(q(root, 'detector-scanner')).toBeNull();
  });

  it('solo buttons appear only for legal values; reveal-reds only when legal', () => {
    const hs = render(makeView());
    expect(all('[data-testid^="action-solo-"]').map((b) => b.getAttribute('data-testid'))).toEqual(['action-solo-4']);
    expect(q(root, 'action-reveal-reds')).toBeNull();
    q(root, 'action-solo-4')!.click();
    expect(hs.solo).toHaveBeenCalledWith(4);

    const reds = makeView();
    reds.seats[0].stands = [[{ cut: true, wire: { color: 'blue', sort: 1 } }, { cut: false, wire: { color: 'red', sort: 3.5 } }]];
    const hs2 = render(reds);
    q(root, 'action-reveal-reds')!.click();
    expect(hs2.revealReds).toHaveBeenCalledOnce();
    expect(q(root, 'cut-value-1')).toBeNull();
  });

  it('no actions when it is not my turn', () => {
    render(makeView({ current: 1 }));
    expect(q(root, 'turn-indicator')!.textContent).toBe("Bob's turn…");
    expect(q(root, 'scanner-toggle')).toBeNull();
    expect(all('[data-testid^="action-solo-"]')).toHaveLength(0);
    expect(all('button.wire:not(:disabled)')).toHaveLength(0);
  });

  it('setup: only my uncut blue wires are clickable', () => {
    const hs = render(makeSetupView());
    expect(q(root, 'phase')!.getAttribute('data-phase')).toBe('setup');
    const enabled = all('button.wire:not(:disabled)').map((b) => b.getAttribute('data-testid'));
    expect(enabled).toEqual(['wire-0-0-0', 'wire-0-0-1', 'wire-0-0-2', 'wire-0-0-4', 'wire-0-1-0', 'wire-0-1-1', 'wire-0-1-2', 'wire-0-1-3']);
    q(root, 'wire-0-0-4')!.click();
    expect(hs.clickWire).toHaveBeenCalledWith({ player: 0, stand: 0, slot: 4 });
    expect(q(root, 'hint')!.textContent).toContain('info token');
  });

  const pending: PendingChoice = {
    kind: 'scannerCut',
    chooser: 1,
    actor: 0,
    value: 1,
    options: [
      { player: 1, stand: 0, slot: 0 },
      { player: 1, stand: 0, slot: 1 },
    ],
  };

  it('pending choice: modal only on the chooser\'s screen', () => {
    render(makeView({ pending }));
    expect(q(root, 'pending-dialog')).toBeNull();
    expect(q(root, 'choose-0')).toBeNull();
    expect(q(root, 'turn-indicator')!.textContent).toBe('Waiting for Bob to choose…');
    expect(all('button.wire:not(:disabled)')).toHaveLength(0);

    const hs = render(makeBobView({ pending }));
    expect(q(root, 'pending-dialog')!.textContent).toContain('Ada scanned your wires naming 1');
    expect(q(root, 'pending-dialog')!.textContent).toContain('which one to cut');
    q(root, 'choose-1')!.click();
    expect(hs.choose).toHaveBeenCalledWith(1);
    expect(q(root, 'wire-1-0-0')!.className).toContain('is-option');
  });

  it('pending info choice explains the token', () => {
    render(makeBobView({ pending: { ...pending, kind: 'scannerInfo', value: 4 } }));
    expect(q(root, 'pending-dialog')!.textContent).toContain('which one gets the info token');
    expect(q(root, 'choose-0')!.textContent).toContain('Put token on A1');
  });

  it('end screen: outcome, every stand revealed, play again for the host only', () => {
    const hs = render(makeOverView(), { isHost: true });
    const out = q(root, 'outcome')!;
    expect(out.getAttribute('data-result')).toBe('lose');
    expect(out.textContent).toContain('red wire');
    expect(q(root, 'phase')!.getAttribute('data-phase')).toBe('over');
    // Teammate wires now face-up.
    expect(q(root, 'wire-1-1-3')!.getAttribute('data-color')).toBe('red');
    expect(q(root, 'wire-1-0-2')!.getAttribute('data-value')).toBe('2');
    expect(q(root, 'wire-1-0-2')!.getAttribute('data-cut')).toBe('false');
    expect(q(root, 'set-aside')!.textContent).toContain('Set aside');
    q(root, 'play-again')!.click();
    expect(hs.playAgain).toHaveBeenCalledOnce();

    render(makeOverView({ outcome: { result: 'win' } }), { isHost: false });
    expect(q(root, 'outcome')!.getAttribute('data-result')).toBe('win');
    expect(q(root, 'play-again')).toBeNull();
    expect(q(root, 'waiting-rematch')).not.toBeNull();
  });

  it('toast and disconnected banner', () => {
    const hs = render(makeView(), { toast: 'Not your turn.', connection: 'disconnected' });
    expect(q(root, 'toast')!.textContent).toContain('Not your turn.');
    q(root, 'toast-close')!.click();
    expect(hs.dismissToast).toHaveBeenCalled();
    expect(q(root, 'disconnected')).not.toBeNull();
  });

  it('cut animation class only on wires flagged as just cut', () => {
    render(makeView(), { justCut: new Set(['1-1-4']) });
    expect(q(root, 'wire-1-1-4')!.className).toContain('just-cut');
    expect(q(root, 'wire-0-1-1')!.className).not.toContain('just-cut');
  });

  it('action log in plain English, newest first', () => {
    renderLog(root, makeView());
    const items = all('[data-testid="action-log"] li').map((li) => li.textContent);
    expect(items[0]).toBe("Bob named 4 on your wire B2: correct! Two 4s cut, revealing Bob's B5.");
    expect(items).toHaveLength(4);
  });
});
