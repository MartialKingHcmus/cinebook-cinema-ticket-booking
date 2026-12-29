import { generateKeyPair, SignJWT } from 'jose';
import { describe, it, expect } from 'vitest';
import { acceptsServiceToken, matchesApiKey } from '../src/shared/service-auth.js';
const { publicKey, privateKey } = await generateKeyPair('EdDSA');
const scope = 'payments:facts:read';
async function check(overrides = {}, key = privateKey, required = scope) {
  const now = Math.floor(Date.now() / 1000);
  const token = await new SignJWT({
    iss: 'core-service',
    aud: 'payment-service',
    scope,
    iat: now,
    exp: now + 60,
    ...overrides,
  })
    .setProtectedHeader({ alg: 'EdDSA' })
    .sign(key);
  return acceptsServiceToken({ token, publicKey, scope: required });
}
describe('Core service credentials', () => {
  it('accepts only the intended operation for up to sixty seconds', async () => {
    expect(await check()).toBe(true);

    expect(await check({ scope: 'other' }, privateKey, 'other')).toBe(false);
  });
  it('rejects overlong and future service credentials', async () => {
    const now = Math.floor(Date.now() / 1000);
    expect(await check({ iat: now - 2, exp: now + 59 })).toBe(false);
    expect(await check({ iat: now + 30, exp: now + 90 })).toBe(false);
  });
  it.each([
    { iss: 'cinebook-core' },
    { aud: 'cinebook-web' },
    { scope: 'other' },
    { iat: undefined },
    { exp: undefined },
    { iat: 1, exp: 60 },
    { iat: 1 },
  ])('rejects invalid claims %o', async (claims) => {
    expect(await check(claims)).toBe(false);
  });
  it('rejects another signing key or missing token', async () => {
    expect(await check({}, (await generateKeyPair('EdDSA')).privateKey)).toBe(false);
    expect(await acceptsServiceToken({ publicKey, scope })).toBe(false);
  });
  it('fails closed for absent, empty, partial and wrong API keys', () => {
    const key = crypto.randomUUID();
    expect(matchesApiKey(key, key)).toBe(true);
    for (const value of [undefined, '', key.slice(1), key + ' ', [key]])
      expect(matchesApiKey(value, key)).toBe(false);
    expect(matchesApiKey('', '')).toBe(false);
  });
});
