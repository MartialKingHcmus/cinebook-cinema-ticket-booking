// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { AppProviders } from '../../app/providers.jsx';
import {
  ForgotPasswordPage,
  LoginPage,
  RegisterPage,
  ResendVerificationPage,
} from './auth-pages.jsx';

afterEach(cleanup);

it.each([
  ['/login', LoginPage],
  ['/register', RegisterPage],
  ['/forgot-password', ForgotPasswordPage],
  ['/resend-verification', ResendVerificationPage],
])('keeps labelled inputs shrinkable and focusable on %s', (path, Page) => {
  const router = createMemoryRouter([{ path, element: <Page /> }], { initialEntries: [path] });
  render(
    <AppProviders initializeAuth={false}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  const inputs = screen.getAllByRole('textbox');
  for (const input of inputs) {
    expect(input.labels.length).toBeGreaterThan(0);
    expect(input.classList.contains('min-w-0')).toBe(true);
    expect(input.classList.contains('max-w-full')).toBe(true);
    input.focus();
    expect(document.activeElement).toBe(input);
  }
  expect(screen.getByRole('button', { name: /đăng nhập|đăng ký|gửi/i }).disabled).toBe(false);
});
