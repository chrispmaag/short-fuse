// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PRESETS } from '../../src/engine/types';
import { renderLobby, type LobbyHandlers } from '../../src/ui/lobby';
import { click, q, typeInto } from './fixtures';

let root: HTMLElement;
const handlers = () => ({
  playAI: vi.fn<LobbyHandlers['playAI']>(),
  hostTable: vi.fn<LobbyHandlers['hostTable']>(),
  joinTable: vi.fn<LobbyHandlers['joinTable']>(),
  setupChanged: vi.fn<NonNullable<LobbyHandlers['setupChanged']>>(),
});

beforeEach(() => {
  document.body.innerHTML = '';
  root = document.createElement('div');
  document.body.appendChild(root);
});

describe('lobby', () => {
  it('has every required control', () => {
    renderLobby(root, {}, handlers());
    for (const id of ['name-input', 'play-ai', 'host-online', 'join-code-input', 'join-btn', 'preset-custom', ...PRESETS.map((p) => `preset-${p.id}`)]) {
      expect(q(root, id), id).not.toBeNull();
    }
    expect(q(root, 'preset-standard')!.getAttribute('aria-checked')).toBe('true');
    expect(q(root, 'custom-panel')!.hidden).toBe(true);
  });

  it('plays with the AI using the chosen preset and the trimmed name', () => {
    const hs = handlers();
    renderLobby(root, {}, hs);
    typeInto(root, 'name-input', '  Ada   Lovelace ');
    click(root, 'preset-hard');
    expect(q(root, 'preset-hard')!.getAttribute('aria-checked')).toBe('true');
    expect(q(root, 'preset-standard')!.getAttribute('aria-checked')).toBe('false');
    click(root, 'play-ai');
    expect(hs.playAI).toHaveBeenCalledWith(PRESETS.find((p) => p.id === 'hard')!.setup, 'Ada Lovelace', 2);
    expect(hs.setupChanged).toHaveBeenCalledWith('hard', expect.anything());
  });

  it('hosts with the chosen preset; an empty name is allowed', () => {
    const hs = handlers();
    renderLobby(root, { preset: 'training' }, hs);
    click(root, 'host-online');
    expect(hs.hostTable).toHaveBeenCalledWith(PRESETS[0].setup, '', 2);
  });

  it('custom panel validates inline and blocks play while invalid', () => {
    const hs = handlers();
    renderLobby(root, {}, hs);
    click(root, 'preset-custom');
    expect(q(root, 'custom-panel')!.hidden).toBe(false);
    expect(q(root, 'custom-error')!.textContent).toBe('');

    typeInto(root, 'custom-yellow-drawn', '4');
    typeInto(root, 'custom-yellow-inplay', '3');
    expect(q(root, 'custom-error')!.textContent).toMatch(/even/);
    expect((q(root, 'play-ai') as HTMLButtonElement).disabled).toBe(true);
    expect((q(root, 'host-online') as HTMLButtonElement).disabled).toBe(true);

    typeInto(root, 'custom-yellow-inplay', '2');
    typeInto(root, 'custom-red-inplay', '5');
    expect(q(root, 'custom-error')!.textContent).toMatch(/Red/);
    typeInto(root, 'custom-red-drawn', '5');
    typeInto(root, 'custom-blue-max', '13');
    expect(q(root, 'custom-error')!.textContent).toMatch(/Blue/);
    typeInto(root, 'custom-blue-max', '8');
    expect(q(root, 'custom-error')!.textContent).toBe('');
    expect((q(root, 'play-ai') as HTMLButtonElement).disabled).toBe(false);

    click(root, 'play-ai');
    expect(hs.playAI).toHaveBeenCalledWith({ blueMax: 8, red: { inPlay: 5, drawn: 5 }, yellow: { inPlay: 2, drawn: 4 }, equipment: true }, '', 2);
  });

  it('custom equipment checkbox is on by default and can be turned off', () => {
    const hs = handlers();
    renderLobby(root, { preset: 'custom' }, hs);
    const box = q(root, 'custom-equipment') as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect(q(root, 'custom-summary')!.textContent).toContain('equipment');
    box.checked = false;
    box.dispatchEvent(new Event('change'));
    expect(q(root, 'custom-summary')!.textContent).not.toContain('equipment');
    click(root, 'host-online');
    expect(hs.hostTable.mock.calls[0][0].equipment).toBe(false);
  });

  it('player count: 2 by default, 2..5 selectable, passed to both factories', () => {
    const hs = handlers();
    const playersChanged = vi.fn();
    renderLobby(root, {}, { ...hs, playersChanged });
    expect(q(root, 'players-2')!.getAttribute('aria-checked')).toBe('true');
    expect(q(root, 'play-ai')!.textContent).toBe('Play with AI teammate');
    for (const n of [3, 4, 5]) expect(q(root, `players-${n}`)).not.toBeNull();
    click(root, 'players-4');
    expect(playersChanged).toHaveBeenCalledWith(4);
    expect(q(root, 'players-4')!.getAttribute('aria-checked')).toBe('true');
    expect(q(root, 'players-2')!.getAttribute('aria-checked')).toBe('false');
    expect(q(root, 'play-ai')!.textContent).toBe('Play with AI teammates');
    expect(q(root, 'players-hint')!.textContent).toBe('One stand each.');
    click(root, 'play-ai');
    expect(hs.playAI.mock.calls[0][2]).toBe(4);
    click(root, 'players-3');
    expect(q(root, 'players-hint')!.textContent).toContain('captain gets 2 stands');
    click(root, 'host-online');
    expect(hs.hostTable.mock.calls[0][2]).toBe(3);
  });

  it('starts from a remembered player count', () => {
    renderLobby(root, { players: 5 }, handlers());
    expect(q(root, 'players-5')!.getAttribute('aria-checked')).toBe('true');
  });

  it('switching back to a preset re-enables the buttons', () => {
    renderLobby(root, {}, handlers());
    click(root, 'preset-custom');
    typeInto(root, 'custom-blue-max', '');
    expect((q(root, 'play-ai') as HTMLButtonElement).disabled).toBe(true);
    click(root, 'preset-tricky');
    expect((q(root, 'play-ai') as HTMLButtonElement).disabled).toBe(false);
    expect(q(root, 'custom-panel')!.hidden).toBe(true);
  });

  it('joins with a normalized code; prefilled from ?join', () => {
    const hs = handlers();
    renderLobby(root, { joinCode: 'ABCDE' }, hs);
    expect((q(root, 'join-code-input') as HTMLInputElement).value).toBe('ABCDE');
    expect(q(root, 'invite')!.textContent).toContain('ABCDE');
    typeInto(root, 'join-code-input', ' ab-cd9 ');
    typeInto(root, 'name-input', 'Bob');
    click(root, 'join-btn');
    expect(hs.joinTable).toHaveBeenCalledWith('ABCD9', 'Bob');
  });

  it('asks for a code when joining with an empty one', () => {
    const hs = handlers();
    renderLobby(root, {}, hs);
    click(root, 'join-btn');
    expect(hs.joinTable).not.toHaveBeenCalled();
    expect(q(root, 'lobby-error')!.textContent).toMatch(/code/);
  });

  it('busy disables every action', () => {
    const ctl = renderLobby(root, {}, handlers());
    ctl.setBusy(true);
    for (const id of ['play-ai', 'host-online', 'join-btn']) expect((q(root, id) as HTMLButtonElement).disabled).toBe(true);
    ctl.setBusy(false);
    expect((q(root, 'play-ai') as HTMLButtonElement).disabled).toBe(false);
  });
});
