import { generateKeyPair, exportPKCS8, exportSPKI } from 'jose';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

function formatSingleLinePem(pem) {
  return JSON.stringify(pem);
}

export async function buildLocalDemoSecretsEnv() {
  const authKeys = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
  const s2sKeys = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });

  const authPrivPem = await exportPKCS8(authKeys.privateKey);
  const authPubPem = await exportSPKI(authKeys.publicKey);
  const s2sPrivPem = await exportPKCS8(s2sKeys.privateKey);
  const s2sPubPem = await exportSPKI(s2sKeys.publicKey);

  const payloadKeyring = JSON.stringify({
    current: 1,
    keys: { 1: randomBytes(32).toString('base64') },
  });
  const fingerprintKeyring = JSON.stringify({
    current: 1,
    keys: { 1: randomBytes(32).toString('base64') },
  });

  return [
    '# Ephemeral local-only development/demo runtime credentials and flags',
    'ENABLE_CORE_AUTH=true',
    'ENABLE_CORE_AUTH_EMAIL=true',
    'ENABLE_TV4_SEAT_RESERVATIONS=true',
    'ENABLE_TV4_BOOKING_TICKETS=true',
    'ENABLE_TV4_BOOKINGS=true',
    'ENABLE_TV4_ADMIN_BOOKINGS=true',
    'ENABLE_TV5_REPORTS_CLIENT=true',
    'ENABLE_CORE_BOOKING_SWEEPER=true',
    'ENABLE_CORE_SHOWTIME_LIFECYCLE_WORKER=true',
    'CORE_SHOWTIME_LIFECYCLE_POLL_INTERVAL_MS=15000',
    'ENABLE_GOV_D06_PII_REDACTION=false',
    'ENABLE_PAYMENT_INTERNAL_API=true',
    'ENABLE_PAYMENT_WEBHOOK_WORKER=true',
    'ENABLE_PAYMENT_DEMO_MODE=false',
    'ENABLE_CORE_MOCK_PAYMENT_PROXY=false',
    'ENABLE_NOTIFICATION_INTERNAL_API=true',
    'ENABLE_NOTIFICATION_EMAIL_WORKER=true',
    'JWT_ACCESS_KEY_ID=auth-local-k1',
    `JWT_ACCESS_PRIVATE_KEY=${formatSingleLinePem(authPrivPem)}`,
    `JWT_ACCESS_PUBLIC_KEY=${formatSingleLinePem(authPubPem)}`,
    `SEAT_HOLD_SECRET=${randomBytes(32).toString('hex')}`,
    `SEAT_GUEST_SESSION_SECRET=${randomBytes(32).toString('hex')}`,
    `SEAT_IP_HASH_PEPPER=${randomBytes(32).toString('hex')}`,
    `TICKET_QR_SECRET_V1=${randomBytes(32).toString('hex')}`,
    `CORE_TO_PAYMENT_API_KEY=${randomBytes(32).toString('hex')}`,
    `PAYMENT_WEBHOOK_SECRET=${randomBytes(32).toString('hex')}`,
    `PAYMENT_DEMO_GRANT_SECRET=${randomBytes(32).toString('hex')}`,
    'S2S_ED25519_KEY_ID=s2s-local-k1',
    `S2S_ED25519_PRIVATE_KEY=${formatSingleLinePem(s2sPrivPem)}`,
    `S2S_ED25519_PUBLIC_KEYS_JSON=${JSON.stringify(JSON.stringify({ 's2s-local-k1': s2sPubPem }))}`,
    `NOTIFICATION_PAYLOAD_KEYS_JSON=${JSON.stringify(payloadKeyring)}`,
    `NOTIFICATION_FINGERPRINT_KEYS_JSON=${JSON.stringify(fingerprintKeyring)}`,
  ].join('\n');
}

if (
  import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` ||
  process.argv[1]?.endsWith('generate-local-env.mjs')
) {
  const outFlagIdx = process.argv.indexOf('--write');
  const secretsBlock = await buildLocalDemoSecretsEnv();
  if (outFlagIdx !== -1 && process.argv[outFlagIdx + 1]) {
    const outPath = path.resolve(process.argv[outFlagIdx + 1]);
    await fs.writeFile(outPath, `${secretsBlock}\n`, { encoding: 'utf8', mode: 0o600 });
    console.log(`Wrote ephemeral local runtime env to ${outPath}`);
  } else {
    process.stdout.write(`${secretsBlock}\n`);
  }
}
