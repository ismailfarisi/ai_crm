import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { useLeaveGuard } from './use-leave-guard';

const followed = vi.fn();

function Page({ active }: { active: boolean }) {
  useLeaveGuard(active, 'Leave?');
  const follow = (e: React.MouseEvent) => {
    e.preventDefault();
    followed();
  };
  return (
    <>
      <a href="/catalog" onClick={follow}>Catalog</a>
      <a href="/files/quote.pdf" target="_blank" onClick={follow}>New tab</a>
      <a href="#main-content" onClick={follow}>Skip</a>
    </>
  );
}

describe('useLeaveGuard', () => {
  let confirm: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    followed.mockReset();
    confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  });
  afterEach(() => confirm.mockRestore());

  it('stays on the page when the answer is no', () => {
    render(<Page active />);
    fireEvent.click(screen.getByText('Catalog'));
    expect(confirm).toHaveBeenCalledWith('Leave?');
    expect(followed).not.toHaveBeenCalled();
  });

  it('follows the link when the answer is yes', () => {
    confirm.mockReturnValue(true);
    render(<Page active />);
    fireEvent.click(screen.getByText('Catalog'));
    expect(followed).toHaveBeenCalledTimes(1);
  });

  it('does not ask when nothing would be lost', () => {
    const { rerender } = render(<Page active />);
    fireEvent.click(screen.getByText('New tab'));
    fireEvent.click(screen.getByText('Skip'));
    rerender(<Page active={false} />);
    fireEvent.click(screen.getByText('Catalog'));
    expect(confirm).not.toHaveBeenCalled();
    expect(followed).toHaveBeenCalledTimes(3);
  });
});
