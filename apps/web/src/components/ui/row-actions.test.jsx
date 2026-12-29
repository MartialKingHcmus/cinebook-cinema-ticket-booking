// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { Button } from './button.jsx';
import { RowActions } from './row-actions.jsx';

afterEach(cleanup);

it('waits for the next row click before closing an expanded action group', () => {
  render(
    <>
      <RowActions label="Phòng A">
        <Button>Sơ đồ A</Button>
        <Button>Sửa phòng A</Button>
      </RowActions>
      <RowActions label="Phòng B">
        <Button>Sơ đồ B</Button>
        <Button>Sửa phòng B</Button>
      </RowActions>
    </>,
  );

  const first = screen.getByRole('button', { name: 'Thao tác: Phòng A' });
  const second = screen.getByRole('button', { name: 'Thao tác: Phòng B' });
  fireEvent.click(first);
  fireEvent.pointerDown(second);
  expect(first.getAttribute('aria-expanded')).toBe('true');

  fireEvent.click(second);
  expect(first.getAttribute('aria-expanded')).toBe('false');
  expect(second.getAttribute('aria-expanded')).toBe('true');

  fireEvent.keyDown(screen.getByRole('button', { name: 'Sửa phòng B' }), { key: 'Escape' });
  expect(second.getAttribute('aria-expanded')).toBe('false');
});
