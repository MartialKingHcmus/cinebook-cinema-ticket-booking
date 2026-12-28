import { authApi } from './auth.api.js';
import { emailOnlySchema } from './auth.schemas.js';
import { authErrorMessage } from './auth-errors.js';

export async function forgotPasswordAction({ request }) {
  if (request.method !== 'POST') throw new Response(null, { status: 405 });
  const data = await request.formData();
  const emails = data.getAll('email');
  const parsed = emailOnlySchema.safeParse({ email: emails.length === 1 ? emails[0] : null });
  if (!parsed.success) return { error: 'Email không hợp lệ.' };
  try {
    await authApi.forgotPassword(parsed.data, { signal: request.signal });
    return { submitted: true };
  } catch (error) {
    if (request.signal.aborted) throw error;
    return {
      error: authErrorMessage({
        code: error.status === 429 ? 'RATE_LIMITED' : undefined,
        status: error.status,
        retryAfter: error.retryAfter,
      }),
    };
  }
}
