// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { EmptyState, ErrorState, LoadingState } from './async-state.jsx';

describe('shared async states', () => {
  it('announces loading and gives empty content a heading', () => {
    render(<LoadingState />);
    expect(screen.getByText('Đang tải dữ liệu…').getAttribute('aria-live')).toBe('polite');
    render(<EmptyState description="Thử bộ lọc khác" />);
    expect(screen.getByRole('heading', { name: 'Chưa có dữ liệu' })).toBeTruthy();
  });
  it('exposes an accessible retry action', () => {
    const retry = vi.fn();
    render(<ErrorState onRetry={retry} />);
    expect(screen.getByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    expect(retry).toHaveBeenCalledOnce();
  });
});
