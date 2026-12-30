import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CuspnowJwtVerifier } from './cuspnow-jwt.verifier';

function toB64Url(buf: Buffer | string): string {
  return Buffer.from(buf)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function createKeyAndSigner(kid: string) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pubJwk = publicKey.export({ format: 'jwk' }) as { kty: string; crv: string; x: string };

  const sign = (payload: Record<string, unknown>, typ = 'JWT') => {
    const h = toB64Url(JSON.stringify({ alg: 'EdDSA', typ, kid }));
    const p = toB64Url(JSON.stringify(payload));
    const sig = crypto.sign(null, Buffer.from(`${h}.${p}`, 'utf8'), privateKey);
    return `${h}.${p}.${toB64Url(sig)}`;
  };

  return {
    jwks: { keys: [{ kty: 'OKP', crv: 'Ed25519', kid, x: pubJwk.x }] },
    sign,
  };
}

describe('CuspnowJwtVerifier', () => {
  it('returns null safely when CUSPNOW_ISSUER is unconfigured', async () => {
    const verifier = new CuspnowJwtVerifier({ issuer: null });
    expect(verifier.isEnabled()).toBe(false);
    expect(await verifier.verifyAuthorizationHeader('Bearer anything')).toBeNull();
  });

  it('verifies valid Ed25519 human JWT and rejects wrong audience', async () => {
    const issuer = 'https://id.cuspnow.com';
    const signer = createKeyAndSigner('kid-1');
    const verifier = new CuspnowJwtVerifier({
      issuer,
      clientId: 'iwalk-web',
      fetchImpl: async () => new Response(JSON.stringify(signer.jwks), { status: 200 }),
    });

    const nowSec = Math.floor(Date.now() / 1000);
    const okJwt = signer.sign({
      iss: issuer,
      sub: 'usr_123',
      aud: 'iwalk-web',
      handle: 'alice',
      trust_level: 1,
      actor_type: 'human',
      iat: nowSec,
      exp: nowSec + 900,
    });
    const verified = await verifier.verifyAuthorizationHeader(`Bearer ${okJwt}`);
    expect(verified).toEqual({
      sub: 'usr_123',
      handle: 'alice',
      trustLevel: 1,
      actorType: 'human',
    });

    const wrongAudJwt = signer.sign({
      iss: issuer,
      sub: 'usr_123',
      aud: 'goodloop-club',
      handle: 'alice',
      iat: nowSec,
      exp: nowSec + 900,
    });
    await expect(verifier.verifyAuthorizationHeader(`Bearer ${wrongAudJwt}`)).rejects.toThrow(/受众/);
  });

  it('blocks bot JWT without paid_spend approval ticket and allows valid ticket', async () => {
    const issuer = 'https://id.cuspnow.com';
    const signer = createKeyAndSigner('kid-bot');
    const verifier = new CuspnowJwtVerifier({
      issuer,
      clientId: 'iwalk-web',
      fetchImpl: async () => new Response(JSON.stringify(signer.jwks), { status: 200 }),
    });
    const nowSec = Math.floor(Date.now() / 1000);
    const botJwt = signer.sign({
      iss: issuer,
      sub: 'usr_owner',
      aud: 'iwalk-web',
      handle: 'owner',
      actor_type: 'bot',
      bot_id: 'bot_1',
      owner_sub: 'usr_owner',
      iat: nowSec,
      exp: nowSec + 900,
    });

    await expect(verifier.verifyAuthorizationHeader(`Bearer ${botJwt}`)).rejects.toThrow(/审批票据/);

    const approval = signer.sign(
      {
        iss: issuer,
        sub: 'bot_1',
        aud: 'iwalk-web',
        owner_sub: 'usr_owner',
        bot_id: 'bot_1',
        risk_category: 'paid_spend',
        iat: nowSec,
        exp: nowSec + 300,
      },
      'bot-approval+jwt',
    );
    const verified = await verifier.verifyAuthorizationHeader(`Bearer ${botJwt}`, approval);
    expect(verified?.actorType).toBe('bot');
    expect(verified?.botId).toBe('bot_1');
  });
});
