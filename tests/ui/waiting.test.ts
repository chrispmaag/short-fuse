// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWaitingRoom, tableReady, type WaitingHandlers, type WaitingModel } from '../../src/ui/waiting';
import { SETUP, click, q, seat } from './fixtures';

let root: HTMLElement;
const model = (over: Partial<WaitingModel> = {}): WaitingModel => ({
  code: 'K7QPX',
  link: 'http://localhost:5197/?join=K7QPX&net=broadcast',
  seats: [seat(0, 'Ada')],
  size: 2,
  myId: 0,
  isHost: true,
  status: 'waiting',
  setup: SETUP,
  error: null,
  starting: false,
  ...over,
});
const handlers = () => ({
  start: vi.fn<WaitingHandlers['start']>(),
  leave: vi.fn<WaitingHandlers['leave']>(),
  setSize: vi.fn<NonNullable<WaitingHandlers['setSize']>>(),
  setSeatAI: vi.fn<NonNullable<WaitingHandlers['setSeatAI']>>(),
});
const all = (sel: string) => [...root.querySelectorAll<HTMLElement>(sel)];
const ai = (id: 0 | 1 | 2 | 3 | 4, name = `AI ${id}`) => seat(id, name, { isAI: true, isHost: false });

beforeEach(() => {
  document.body.innerHTML = '';
  root = document.createElement('div');
  document.body.appendChild(root);
});

describe('waiting room', () => {
  it('shows the share link, code, setup and an open seat; Start is disabled alone', () => {
    renderWaitingRoom(root, model(), handlers());
    expect(q(root, 'share-link')!.textContent).toBe('http://localhost:5197/?join=K7QPX&net=broadcast');
    expect(q(root, 'share-link')!.getAttribute('href')).toBe('http://localhost:5197/?join=K7QPX&net=broadcast');
    expect(q(root, 'table-code')!.textContent).toBe('K7QPX');
    expect(q(root, 'copy-link')).not.toBeNull();
    expect(q(root, 'waiting-setup')!.textContent).toContain('Blue 1–4');
    expect(q(root, 'seat-count')!.textContent).toBe('Seats 1/2');
    expect(q(root, 'seat-row-1')!.getAttribute('data-open')).toBe('true');
    expect((q(root, 'start-btn') as HTMLButtonElement).disabled).toBe(true);
  });

  it('lists seats 0..size-1, filled or open, with AI marked', () => {
    renderWaitingRoom(root, model({ size: 5, seats: [seat(0, 'Ada'), ai(2), seat(3, 'Cy')] }), handlers());
    expect(all('[data-testid^="seat-row-"]')).toHaveLength(5);
    expect(q(root, 'seat-count')!.textContent).toBe('Seats 3/5');
    expect(q(root, 'seat-row-1')!.textContent).toContain('Open seat');
    expect(q(root, 'seat-row-2')!.getAttribute('data-ai')).toBe('true');
    expect(q(root, 'seat-row-2')!.textContent).toContain('AI');
    expect(q(root, 'seat-row-4')!.getAttribute('data-open')).toBe('true');
  });

  it('host: table-size buttons resize (never below a seated human)', () => {
    const hs = handlers();
    renderWaitingRoom(root, model({ size: 4, seats: [seat(0, 'Ada'), seat(2, 'Cy'), ai(3)] }), hs);
    expect(q(root, 'table-size-4')!.getAttribute('aria-checked')).toBe('true');
    expect((q(root, 'table-size-2') as HTMLButtonElement).disabled).toBe(true); // would drop Cy (seat 2)
    expect((q(root, 'table-size-3') as HTMLButtonElement).disabled).toBe(false);
    click(root, 'table-size-5');
    expect(hs.setSize).toHaveBeenCalledWith(5);
  });

  it('host: Add AI on open seats, Remove AI on AI seats, nothing on humans or seat 0', () => {
    const hs = handlers();
    renderWaitingRoom(root, model({ size: 4, seats: [seat(0, 'Ada'), seat(1, 'Bob'), ai(2)] }), hs);
    expect(q(root, 'seat-ai-0')).toBeNull();
    expect(q(root, 'seat-ai-1')).toBeNull();
    expect(q(root, 'seat-ai-2')!.textContent).toBe('Remove AI');
    expect(q(root, 'seat-ai-3')!.textContent).toBe('Add AI');
    click(root, 'seat-ai-3');
    expect(hs.setSeatAI).toHaveBeenCalledWith(3, true);
    click(root, 'seat-ai-2');
    expect(hs.setSeatAI).toHaveBeenCalledWith(2, false);
  });

  it('Start needs every seat filled and every human connected', () => {
    const hs = handlers();
    renderWaitingRoom(root, model({ size: 3, seats: [seat(0, 'Ada'), seat(1, 'Bob')] }), hs);
    expect((q(root, 'start-btn') as HTMLButtonElement).disabled).toBe(true);
    expect(q(root, 'start-hint')!.textContent).toContain('1 open seat');
    renderWaitingRoom(root, model({ size: 3, seats: [seat(0, 'Ada'), seat(1, 'Bob', { connected: false }), ai(2)] }), hs);
    expect((q(root, 'start-btn') as HTMLButtonElement).disabled).toBe(true);
    renderWaitingRoom(root, model({ size: 3, seats: [seat(0, 'Ada'), seat(1, 'Bob'), ai(2)] }), hs);
    const btn = q(root, 'start-btn') as HTMLButtonElement;
    expect(btn.disabled).toBe(false);
    btn.click();
    expect(hs.start).toHaveBeenCalledOnce();
    expect(tableReady([seat(0, 'A'), ai(1)], 2)).toBe(true);
    expect(tableReady([seat(0, 'A'), ai(2)], 3)).toBe(false);
  });

  it('the guest sees the size and seats but no controls', () => {
    renderWaitingRoom(root, model({ myId: 1, isHost: false, size: 4, seats: [seat(0, 'Ada'), seat(1, 'Bob')] }), handlers());
    expect(q(root, 'start-btn')).toBeNull();
    expect(q(root, 'table-size-3')).toBeNull();
    expect(all('[data-testid^="seat-ai-"]')).toHaveLength(0);
    expect(q(root, 'seat-count')!.textContent).toBe('Seats 2/4');
    expect(root.textContent).toContain('Table size: 4');
    expect(q(root, 'waiting-host')!.textContent).toContain('Waiting for Ada to start');
  });

  it('shows start errors and lets you leave', () => {
    const hs = handlers();
    renderWaitingRoom(root, model({ error: 'Need two players.' }), hs);
    expect(q(root, 'start-error')!.textContent).toBe('Need two players.');
    click(root, 'leave-table');
    expect(hs.leave).toHaveBeenCalledOnce();
  });
});
