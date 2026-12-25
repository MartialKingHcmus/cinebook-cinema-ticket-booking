// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Link, useLocation } from 'react-router';
import { Button } from './button.jsx';
afterEach(cleanup);
function Location() {
  return <output data-testid="location">{useLocation().pathname}</output>;
}
it('guards disabled and loading Link handlers and restores navigation after loading', () => {
  const parent = vi.fn(),
    child = vi.fn();
  function View({ disabled, loading }) {
    return (
      <MemoryRouter>
        <Button asChild disabled={disabled} loading={loading} onClick={parent}>
          <Link to="/next" onClick={child}>
            Đi tiếp
          </Link>
        </Button>
        <Location />
      </MemoryRouter>
    );
  }
  const { rerender } = render(<View disabled />);
  let link = screen.getByRole('link', { name: 'Đi tiếp' });
  expect(link.getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(link);
  fireEvent.keyDown(link, { key: 'Enter' });
  expect(parent).not.toHaveBeenCalled();
  expect(child).not.toHaveBeenCalled();
  expect(screen.getByTestId('location').textContent).toBe('/');
  rerender(<View loading />);
  link = screen.getByRole('link', { name: 'Đi tiếp' });
  expect(link.getAttribute('aria-busy')).toBe('true');
  fireEvent.click(link);
  expect(parent).not.toHaveBeenCalled();
  expect(child).not.toHaveBeenCalled();
  rerender(<View />);
  fireEvent.click(screen.getByRole('link', { name: 'Đi tiếp' }));
  expect(parent).toHaveBeenCalledOnce();
  expect(child).toHaveBeenCalledOnce();
  expect(screen.getByTestId('location').textContent).toBe('/next');
});
it.each(['disabled', 'loading'])('preserves native button %s through Slot', (key) => {
  const handler = vi.fn();
  render(
    <Button asChild {...{ [key]: true }}>
      <button onClick={handler}>Lưu</button>
    </Button>,
  );
  const b = screen.getByRole('button', { name: 'Lưu' });
  expect(b.disabled).toBe(true);
  if (key === 'loading') expect(b.getAttribute('aria-busy')).toBe('true');
  fireEvent.click(b);
  expect(handler).not.toHaveBeenCalled();
});
it('rejects unsupported composed elements', () => {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  expect(() =>
    render(
      <Button asChild disabled>
        <div>Đi</div>
      </Button>,
    ),
  ).toThrow('supports');
  spy.mockRestore();
});

it.each([
  ['anchor', 'disabled'],
  ['anchor', 'loading'],
  ['router', 'disabled'],
  ['router', 'loading'],
])('allows keyboard traversal but blocks activation of %s while %s', (kind, state) => {
  const parent = vi.fn();
  const child = vi.fn();
  const ancestor = vi.fn();
  const props = { onClick: child, onAuxClick: child, onKeyDown: child, onKeyUp: child };
  render(
    <MemoryRouter>
      <div onKeyDown={ancestor} onKeyUp={ancestor}>
        <Button
          asChild
          {...{ [state]: true }}
          onClick={parent}
          onAuxClick={parent}
          onKeyDown={parent}
          onKeyUp={parent}
        >
          {kind === 'anchor' ? (
            <a href="#next" {...props}>
              Next
            </a>
          ) : (
            <Link to="/next" {...props}>
              Next
            </Link>
          )}
        </Button>
      </div>
      <Location />
    </MemoryRouter>,
  );
  const link = screen.getByRole('link', { name: 'Next' });
  for (const event of [fireEvent.keyDown, fireEvent.keyUp]) {
    expect(event(link, { key: 'Tab' })).toBe(true);
    expect(event(link, { key: 'Tab', shiftKey: true })).toBe(true);
    expect(event(link, { key: 'Escape' })).toBe(true);
    expect(event(link, { key: 'Enter' })).toBe(false);
  }
  expect(ancestor).toHaveBeenCalledTimes(6);
  expect(fireEvent.click(link)).toBe(false);
  expect(
    fireEvent(link, new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true })),
  ).toBe(false);
  expect(parent).not.toHaveBeenCalled();
  expect(child).not.toHaveBeenCalled();
  expect(screen.getByTestId('location').textContent).toBe('/');
});
