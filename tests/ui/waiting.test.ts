// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWaitingRoom, type WaitingModel } from '../../src/ui/waiting';
import { SETUP, click, q, seat } from './fixtures';

let root: HTMLElement;
const model = (over: Partial<WaitingModel> = {}): WaitingModel => ({
  code: 'K7QPX',
  link: 'http://localhost:5197/?join=K7QPX&net=broadcast',
  seats: [seat(0, 'Ada')],
  myId: 0,
  isHost: true,
  status: 'waiting',
  setup: SETUP,
  error: null,
  starting: false,
  ...over,
});

beforeEach(() => {
  document.body.innerHTML = '';
  root = document.createElement('div');
  document.body.appendChild(root);
});

describe('waiting room', () => {
  it('shows the share link, code, setup and an open seat; Start is disabled alone', () => {
    renderWaitingRoom(root, model(), { start: vi.fn(), leave: vi.fn() });
    expect(q(root, 'share-link')!.textContent).toBe('http://localhost:5197/?join=K7QPX&net=broadcast');
    expect(q(root, 'share-link')!.getAttribute('href')).toBe('http://localhost:5197/?join=K7QPX&net=broadcast');
    expect(q(root, 'table-code')!.textContent).toBe('K7QPX');
    expect(q(root, 'copy-link')).not.toBeNull();
    expect(q(root, 'waiting-setup')!.textContent).toContain('Blue 1–4');
    expect(q(root, 'seat-count')!.textContent).toBe('Seats 1/2');
    expect((q(root, 'start-btn') as HTMLButtonElement).disabled).toBe(true);
  });

  it('enables Start for the host once both seats are filled', () => {
    const start = vi.fn();
    renderWaitingRoom(root, model({ seats: [seat(0, 'Ada'), seat(1, 'Bob')] }), { start, leave: vi.fn() });
    expect(q(root, 'seat-row-1')!.textContent).toContain('Bob');
    const btn = q(root, 'start-btn') as HTMLButtonElement;
    expect(btn.disabled).toBe(false);
    btn.click();
    expect(start).toHaveBeenCalledOnce();
  });

  it('a disconnected guest does not count as filled', () => {
    renderWaitingRoom(root, model({ seats: [seat(0, 'Ada'), seat(1, 'Bob', { connected: false })] }), { start: vi.fn(), leave: vi.fn() });
    expect((q(root, 'start-btn') as HTMLButtonElement).disabled).toBe(true);
  });

  it('the guest sees no Start button, only who to wait for', () => {
    renderWaitingRoom(root, model({ myId: 1, isHost: false, seats: [seat(0, 'Ada'), seat(1, 'Bob')] }), { start: vi.fn(), leave: vi.fn() });
    expect(q(root, 'start-btn')).toBeNull();
    expect(q(root, 'waiting-host')!.textContent).toContain('Waiting for Ada to start');
  });

  it('shows start errors and lets you leave', () => {
    const leave = vi.fn();
    renderWaitingRoom(root, model({ error: 'Need two players.' }), { start: vi.fn(), leave });
    expect(q(root, 'start-error')!.textContent).toBe('Need two players.');
    click(root, 'leave-table');
    expect(leave).toHaveBeenCalledOnce();
  });
});
