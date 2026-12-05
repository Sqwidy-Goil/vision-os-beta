import { describe, expect, it, vi } from 'vitest';
import { createUpdateNotice } from '../src/core/updateNotice';

describe('the "reload to update" notice', () => {
  it('stays hidden until a newer build is published', async () => {
    const button = { hidden: true, addEventListener: vi.fn() } as unknown as HTMLButtonElement;
    const notice = createUpdateNotice(button, vi.fn(async () => null), vi.fn());
    await notice.check();
    expect(button.hidden).toBe(true);
  });

  it('shows once, and reports that a newer build exists', async () => {
    const button = { hidden: true, addEventListener: vi.fn() } as unknown as HTMLButtonElement;
    const onFound = vi.fn();
    const notice = createUpdateNotice(button, vi.fn(async () => '20261202130000'), onFound);
    await notice.check();
    await notice.check();
    expect(button.hidden).toBe(false);
    expect(onFound).toHaveBeenCalledOnce();
  });

  it('reloads the page when the button is pressed', () => {
    const button = { hidden: true, addEventListener: vi.fn() } as unknown as HTMLButtonElement;
    const reload = vi.fn();
    createUpdateNotice(button, vi.fn(async () => null), vi.fn(), reload);
    const [, handler] = (button.addEventListener as ReturnType<typeof vi.fn>).mock.calls[0] as [string, () => void];
    handler();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('never reloads on its own', async () => {
    const button = { hidden: true, addEventListener: vi.fn() } as unknown as HTMLButtonElement;
    const reload = vi.fn();
    const notice = createUpdateNotice(button, vi.fn(async () => '20261202130000'), vi.fn(), reload);
    await notice.check();
    expect(reload).not.toHaveBeenCalled();
  });
});
