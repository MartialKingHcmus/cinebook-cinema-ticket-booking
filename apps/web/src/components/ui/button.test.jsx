// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Link } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HomePage } from '../../routes/home.jsx';
import { Button } from './button.jsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Button compatibility & semantic variants (B10.A)', () => {
  it('preserves default <button> rendering, className merging, prop forwarding, and disabled semantics', () => {
    const onClick = vi.fn();
    const { rerender } = render(
      <Button type="submit" aria-label="Lưu thay đổi" className="custom-gap px-6" onClick={onClick}>
        Lưu
      </Button>,
    );

    const button = screen.getByRole('button', { name: 'Lưu thay đổi' });
    expect(button.tagName).toBe('BUTTON');
    expect(button.getAttribute('type')).toBe('submit');
    expect(button.className).toContain('custom-gap');
    expect(button.className).toContain('px-6');
    expect(button.className).not.toContain('text-white');
    expect(button.className).not.toContain('hover:opacity-90');
    expect(button.className).not.toContain('disabled:opacity-50');
    expect(button.className).toContain('bg-primary');
    expect(button.className).toContain('text-primary-foreground');
    expect(button.className).toContain('disabled:bg-disabled-background');
    expect(button.className).toContain('disabled:text-disabled-foreground');
    expect(button.className).toContain('focus-visible:outline-focus');

    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(
      <Button disabled onClick={onClick}>
        Lưu
      </Button>,
    );
    const disabledBtn = screen.getByRole('button', { name: 'Lưu' });
    expect(disabledBtn.disabled).toBe(true);
    fireEvent.click(disabledBtn);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('supports all approved semantic variants without hardcoded text-white or opacity hover/disabled', () => {
    const expectedClasses = {
      default: ['bg-primary', 'text-primary-foreground'],
      primary: ['bg-primary', 'text-primary-foreground'],
      secondary: ['bg-secondary-background', 'text-secondary-foreground'],
      outline: ['border-border-interactive', 'bg-surface', 'text-foreground'],
      ghost: ['bg-transparent', 'text-foreground'],
      destructive: ['bg-destructive', 'text-destructive-foreground'],
    };

    for (const [variant, required] of Object.entries(expectedClasses)) {
      const { unmount } = render(<Button variant={variant}>{variant}</Button>);
      const el = screen.getByRole('button', { name: variant });
      for (const tokenClass of required) {
        expect(el.className, `variant "${variant}" missing "${tokenClass}"`).toContain(tokenClass);
      }
      expect(el.className).not.toContain('text-white');
      expect(el.className).not.toContain('hover:opacity-');
      expect(el.className).not.toContain('disabled:opacity-');
      unmount();
    }
  });

  it('preserves asChild + Slot composition with React Router Link and HomePage', async () => {
    render(
      <MemoryRouter>
        <Button asChild variant="outline" className="extra-link-cls">
          <Link to="/shows">Xem lịch chiếu</Link>
        </Button>
      </MemoryRouter>,
    );

    const link = screen.getByRole('link', { name: 'Xem lịch chiếu' });
    expect(link.tagName).toBe('A');
    expect(link.getAttribute('href')).toBe('/shows');
    expect(link.className).toContain('extra-link-cls');
    expect(link.className).toContain('border-border-interactive');
    expect(link.className).toContain('text-foreground');
    expect(link.className).not.toContain('text-white');

    cleanup();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ data: [], meta: { totalItems: 0, requestId: 'req-home-test' } }),
            {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            },
          ),
      ),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/?season=off']}>
          <HomePage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const homeLink = await screen.findByRole('link', { name: 'Khám phá phim' });
    expect(homeLink.tagName).toBe('A');
    expect(homeLink.getAttribute('href')).toBe('/movies');
    expect(homeLink.className).toContain('bg-primary');
    expect(homeLink.className).toContain('text-primary-foreground');
    expect(homeLink.className).not.toContain('text-white');
  });
});
