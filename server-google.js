import crypto from 'node:crypto';

// Google sign-in for organisers: the OpenID Connect authorization-code flow,
// using only node:crypto and the built-in fetch. Endpoints come from the
// discovery document, so tests can point GOOGLE_DISCOVERY_URL at a mock.
const DISCOVERY_URL = 'https://accounts.google.com/.well-known/openid-configuration';
const CACHE_MS = 60 * 60 * 1000;

export function googleSignIn({ clientId, clientSecret, baseUrl, discoveryUrl = DISCOVERY_URL }) {
  const redirectUri = `${baseUrl}/auth/google/callback`;
  let discovery, discoveredAt = 0, keys = [], keysAt = 0;

  async function getJson(url, options) {
    const response = await fetch(url, { ...options, signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`${url} returned ${response.status}`);
    return response.json();
  }
  async function endpoints() {
    if (!discovery || Date.now() - discoveredAt > CACHE_MS) {
      discovery = await getJson(discoveryUrl);
      discoveredAt = Date.now();
    }
    return discovery;
  }
  async function signingKey(kid) {
    let key = keys.find(k => k.kid === kid);
    if (!key || Date.now() - keysAt > CACHE_MS) {
      keys = (await getJson((await endpoints()).jwks_uri)).keys || [];
      keysAt = Date.now();
      key = keys.find(k => k.kid === kid);
    }
    if (key?.kty !== 'RSA') throw new Error('Unknown ID token signing key');
    return crypto.createPublicKey({ key, format: 'jwk' });
  }

  // Checks the signature and claims the OpenID Connect spec requires.
  async function verify(idToken, nonce) {
    const [header, payload, signature] = String(idToken).split('.');
    const decode = part => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    const { alg, kid } = decode(header);
    if (alg !== 'RS256') throw new Error('Unexpected ID token algorithm');
    const signed = crypto.verify('RSA-SHA256', Buffer.from(`${header}.${payload}`), await signingKey(kid),
      Buffer.from(signature || '', 'base64url'));
    if (!signed) throw new Error('Invalid ID token signature');
    const claims = decode(payload);
    const { issuer } = await endpoints();
    // Google documents both forms of its issuer.
    if (claims.iss !== issuer && `https://${claims.iss}` !== issuer) throw new Error('Wrong ID token issuer');
    if (claims.aud !== clientId) throw new Error('Wrong ID token audience');
    if (!(claims.exp * 1000 > Date.now())) throw new Error('Expired ID token');
    if (!nonce || claims.nonce !== nonce) throw new Error('Wrong ID token nonce');
    if (typeof claims.sub !== 'string' || !claims.sub) throw new Error('Missing ID token subject');
    return claims;
  }

  return {
    async authorizationUrl(state, nonce) {
      const url = new URL((await endpoints()).authorization_endpoint);
      for (const [name, value] of Object.entries({
        client_id: clientId, response_type: 'code', scope: 'openid email', redirect_uri: redirectUri,
        state, nonce, prompt: 'select_account',
      })) url.searchParams.set(name, value);
      return url.href;
    },
    // Exchanges the code for tokens and returns the verified ID token claims.
    async claims(code, nonce) {
      const { token_endpoint: tokenUrl } = await endpoints();
      const { id_token: idToken } = await getJson(tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, grant_type: 'authorization_code',
        }),
      });
      return verify(idToken, nonce);
    },
  };
}
