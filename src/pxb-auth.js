import {createHash, randomBytes} from 'node:crypto';
import * as oidc from 'oauth4webapi';
import {transaction} from './db.js';

const provider = 'pxb';
export const pxbIssuer = 'https://www.91pxb.com/';
const transactionAge = 600;
const sessionAge = 8 * 60 * 60;
const clock = () => Math.floor(Date.now() / 1000);
const opaque = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('hex');
const trimSlash = value => typeof value === 'string' ? value.replace(/\/$/, '') : '';
const companyKey = value => {
  if (typeof value !== 'string' && !Number.isSafeInteger(value)) return null;
  return /^[1-9]\d{0,19}$/.test(String(value)) ? String(value) : null;
};
const safeSubject = value => typeof value === 'string' && /^[\x21-\x7e]{1,255}$/.test(value);
const denied = (status, message) => Object.assign(Error(message), {status});

function tokenIssuerMetadata(metadata, idToken) {
  if (typeof idToken === 'string') {
    // Select between the two configured issuer spellings before the library verifies the token.
    try {
      const {iss}=JSON.parse(Buffer.from(idToken.split('.')[1],'base64url').toString('utf8'));
      if (iss===trimSlash(metadata.issuer)) return {...metadata,issuer:iss};
    } catch {
      // The OIDC library will reject a malformed token.
    }
  }
  return metadata;
}

export function readPxbConfig(env = process.env) {
  const {PXB_CLIENT_ID:clientId, PXB_CLIENT_SECRET:clientSecret,
    PXB_REDIRECT_URI:redirectUri, PXB_COMPANY_ID:companyId} = env;
  if (![clientId, clientSecret, redirectUri, companyId].some(Boolean)) return null;
  const config=pxbConfig({clientId, clientSecret, redirectUri, companyId:companyId ?? '1861'});
  if(env.PXB_DIRECTORY_URL && env.PXB_DIRECTORY_TOKEN){
    config.directory={url:env.PXB_DIRECTORY_URL,token:env.PXB_DIRECTORY_TOKEN};
  }
  return config;
}

export function pxbConfig({clientId, clientSecret, redirectUri, companyId, mockIssuer}) {
  const callback = new URL(redirectUri ?? 'invalid:', 'invalid:');
  const issuer = new URL(mockIssuer ?? pxbIssuer);
  const mock = mockIssuer !== undefined;
  const loopback = url => url.protocol === 'http:' && url.hostname === '127.0.0.1';
  if (!clientId || !clientSecret || !companyKey(companyId) ||
      callback.pathname !== '/auth/callback' || callback.href !== redirectUri ||
      callback.username || callback.password || callback.search || callback.hash ||
      (mock ? process.env.NODE_ENV === 'production' ||
        !(loopback(callback) || callback.protocol==='https:' && callback.hostname==='127.0.0.1') || !loopback(issuer)
        : callback.protocol !== 'https:') ||
      issuer.href !== issuer.origin + '/') {
    throw Error('请检查培训宝 Client ID、Client Secret、企业 ID 和登记的回调地址');
  }
  return {clientId, clientSecret, redirectUri, companyId:companyKey(companyId),
    issuer:issuer.href, origin:callback.origin, host:callback.host, mock};
}

export function auditIdentity(db, userId, action) {
  db.prepare('INSERT INTO identity_audit(user_id,action) VALUES (?,?)').run(userId, action);
}

export function createAccount(db, companyId, student, name) {
  const userId = Number(db.prepare(`
    INSERT INTO users(id,name) SELECT MAX(COALESCE(MAX(id),0),0)+1,? FROM users
  `).run(name).lastInsertRowid);
  db.prepare('INSERT INTO pxb_accounts VALUES (?,?,?)').run(userId, companyId, student);
  return userId;
}

function registerIdentity(db, owner, config, info, claims) {
  const student = companyKey(info.pxb_student_id);
  if (!safeSubject(info.sub) || !student || companyKey(info.pxb_root_company_id) !== config.companyId ||
      (info.iss !== undefined && trimSlash(info.iss) !== trimSlash(config.issuer)) ||
      (claims?.pxb_root_company_id !== undefined && companyKey(claims.pxb_root_company_id) !== config.companyId) ||
      (claims?.pxb_student_id !== undefined && companyKey(claims.pxb_student_id) !== student)) {
    throw denied(403, '此账号无法访问本企业工作台');
  }
  const issuer = trimSlash(config.issuer);
  const name = typeof info.name === 'string' ? info.name.trim().slice(0, 150) : '';
  const identity = db.prepare(`
    SELECT e.user_id,p.company_id,p.student_id
    FROM external_identities e LEFT JOIN pxb_accounts p ON p.user_id=e.user_id
    WHERE e.provider=? AND e.issuer=? AND e.subject=?`).get(provider, issuer, info.sub);
  let userId;
  if (identity) {
    if (identity.company_id !== config.companyId || identity.student_id !== student) {
      throw denied(403, '此账号无法访问本企业工作台');
    }
    userId = identity.user_id;
    if (name) db.prepare('UPDATE users SET name=? WHERE id=? AND enabled').run(name, userId);
  } else {
    const imported = db.prepare('SELECT user_id FROM pxb_accounts WHERE company_id=? AND student_id=?')
      .get(config.companyId, student);
    if (imported) {
      // Only a roster entry that has never had an identity or a role can be claimed.
      if (db.prepare('SELECT 1 FROM external_identities WHERE user_id=?').get(imported.user_id) ||
          db.prepare('SELECT 1 FROM memberships WHERE user_id=?').get(imported.user_id)) {
        throw denied(403, '此学员已有其他身份');
      }
      userId = imported.user_id;
      if (name) db.prepare('UPDATE users SET name=? WHERE id=? AND enabled').run(name, userId);
    } else {
      userId = createAccount(db, config.companyId, student, name || '培训宝员工');
    }
    db.prepare('INSERT INTO external_identities VALUES (?,?,?,?)').run(provider, issuer, info.sub, userId);
    auditIdentity(db, userId, 'registered');
  }
  if (!claims) auditIdentity(db, userId, 'userinfo_only');
  const allowed = db.prepare(`
    SELECT CASE WHEN m.enabled THEN m.role END AS role FROM users u LEFT JOIN memberships m ON m.user_id=u.id
    JOIN organizations o ON o.id=?
    WHERE u.id=? AND u.enabled AND o.enabled
      AND (m.user_id IS NULL OR m.organization_id=o.id)`).get(owner, userId);
  if (!allowed) return null;
  if (!allowed.role && !db.prepare('SELECT 1 FROM pxb_candidates WHERE user_id=?').get(userId)) {
    // Never match an existing applicant by display name.
    const row=db.prepare('INSERT INTO candidates(name) SELECT name FROM users WHERE id=?').run(userId);
    db.prepare('INSERT INTO pxb_candidates VALUES (?,?)').run(userId,row.lastInsertRowid);
  }
  return {userId, candidate:!allowed.role};
}

const workspaces = new Set(['/', '/jobs', '/candidates', '/pipeline', '/interviews', '/my-interviews']);
function returnPath(value) {
  if (!value || value.length > 1024 || !value.startsWith('/') || value.startsWith('//') ||
      /[\\\u0000-\u0020\u007f]/.test(value)) return '/';
  const url = new URL(value, 'https://recruitment.invalid');
  return url.origin === 'https://recruitment.invalid' && workspaces.has(url.pathname)
    ? url.pathname + url.search : '/';
}

export function createPxbAuth(db, owner, config) {
  const {issuer, clientId, clientSecret, redirectUri, mock} = config;
  const client = {client_id:clientId, id_token_signed_response_alg:'RS256'};
  const clientAuth = oidc.ClientSecretPost(clientSecret);
  const pending = new Map();
  const secure = new URL(redirectUri).protocol==='https:';
  const cookiePrefix = (secure ? '__Host-' : '') + (mock ? 'recruitment_demo_' : 'recruitment_');
  const sessionCookie = cookiePrefix + 'session';
  const loginCookie = cookiePrefix + 'login';
  const cookie = (name, value, age) =>
    `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure ? '; Secure' : ''}`;
  function token(req, name) {
    const matches = (req.headers.cookie ?? '').split(';').map(item => item.trim())
      .filter(item => item.startsWith(name + '='));
    const value = matches.length === 1 ? matches[0].slice(name.length + 1) : '';
    return /^[\w-]{43}$/.test(value) ? value : null;
  }
  function redirect(res, location, cookies = []) {
    res.writeHead(303, {Location:location, 'Cache-Control':'no-store', 'Set-Cookie':cookies});
    res.end();
  }
  const httpOptions = () => ({[oidc.allowInsecureRequests]:mock, signal:AbortSignal.timeout(10000)});
  let discovery;
  function metadata() {
    discovery ??= (async () => {
      const response = await fetch(new URL('/oauth/discovery.php', issuer),
        {redirect:'error', signal:AbortSignal.timeout(10000)});
      if (!response.ok) throw Error('Discovery rejected');
      const as = await response.json();
      if (trimSlash(as.issuer) !== trimSlash(issuer)) throw Error('Issuer mismatch');
      for (const key of ['authorization_endpoint', 'token_endpoint', 'userinfo_endpoint', 'jwks_uri']) {
        const endpoint = new URL(as[key]);
        if (endpoint.origin !== new URL(issuer).origin || endpoint.username || endpoint.password || endpoint.hash) {
          throw Error('Unexpected provider endpoint');
        }
      }
      // The provider emits ID Token issuer with a trailing slash.
      return {...as, issuer};
    })().catch(error => {
      discovery = undefined;
      throw error;
    });
    return discovery;
  }

  function session(req) {
    const value = token(req, sessionCookie);
    if (!value) return null;
    return db.prepare(`
      SELECT u.id,u.name,CASE WHEN m.enabled THEN m.role END AS role,
        CASE WHEN m.enabled THEN m.organization_id END AS organization_id FROM login_sessions s
      JOIN pxb_accounts p ON p.user_id=s.user_id JOIN users u ON u.id=p.user_id
      LEFT JOIN memberships m ON m.user_id=u.id JOIN organizations o ON o.id=?
      WHERE s.token_hash=? AND s.expires_at>? AND p.company_id=?
        AND (m.user_id IS NULL OR m.organization_id=o.id) AND o.enabled AND u.enabled
        AND EXISTS(SELECT 1 FROM external_identities e WHERE e.user_id=u.id AND e.provider=? AND e.issuer=?)
    `).get(owner, digest(value), clock(), config.companyId, provider, trimSlash(issuer)) ?? null;
  }
  function checkWrite(req) {
    if (req.headers.origin !== config.origin || req.headers['sec-fetch-site'] === 'cross-site') {
      throw denied(403, '拒绝跨站写入');
    }
  }
  async function begin(req, res, url) {
    const as = await metadata();
    const id = opaque();
    const state = oidc.generateRandomState();
    const nonce = oidc.generateRandomNonce();
    const verifier = oidc.generateRandomCodeVerifier();
    const challenge = await oidc.calculatePKCECodeChallenge(verifier);
    for (const [key, attempt] of pending) {
      if (attempt.expires <= clock()) pending.delete(key);
    }
    pending.delete(token(req, loginCookie));
    if (pending.size >= 1024) throw denied(503, '登录请求较多，请稍后重试');
    pending.set(id, {state, nonce, verifier, expires:clock() + transactionAge,
      path:returnPath(url.searchParams.get('return_to'))});
    const authorize = new URL(as.authorization_endpoint);
    for (const [key, value] of Object.entries({client_id:clientId, redirect_uri:redirectUri,
      response_type:'code', scope:'openid profile pxb', state, nonce,
      code_challenge:challenge, code_challenge_method:'S256'})) authorize.searchParams.set(key, value);
    redirect(res, authorize.href, [cookie(loginCookie, id, transactionAge)]);
  }
  async function callback(req, res, url) {
    const id = token(req, loginCookie);
    const attempt = pending.get(id);
    pending.delete(id);
    const cleared = cookie(loginCookie, '', 0);
    try {
      if (!attempt || attempt.expires <= clock()) throw Error('Missing login transaction');
      const as = await metadata();
      const params = oidc.validateAuthResponse(as, client, url.searchParams, attempt.state);
      const response = await oidc.authorizationCodeGrantRequest(as, client, clientAuth, params,
        redirectUri, attempt.verifier, httpOptions());
      // PXB can omit the ID Token. Verify the nonce and JWKS signature whenever a token is supplied.
      const body = response.ok ? await response.clone().json() : {};
      const hasIdToken = Object.hasOwn(body, 'id_token');
      const tokenMetadata = tokenIssuerMetadata(as,body.id_token);
      const tokens = await oidc.processAuthorizationCodeResponse(tokenMetadata, client, response,
        hasIdToken ? {expectedNonce:attempt.nonce} : undefined);
      const claims = oidc.getValidatedIdTokenClaims(tokens);
      if (claims) {
        const audience = Array.isArray(claims.aud) && claims.aud.length === 1 ? claims.aud[0] : claims.aud;
        if (audience !== clientId ||
            (claims.azp !== undefined && claims.azp !== clientId) ||
            !Number.isFinite(claims.iat) || claims.iat > clock() + 60 || !safeSubject(claims.sub)) {
          throw Error('Invalid ID Token claims');
        }
        await oidc.validateApplicationLevelSignature(as, response, httpOptions());
      }
      const userInfo = await oidc.userInfoRequest(as, client, tokens.access_token, httpOptions());
      if (userInfo.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        throw Error('Expected JSON UserInfo');
      }
      const info = await oidc.processUserInfoResponse(as, client, claims?.sub ?? oidc.skipSubjectCheck, userInfo);
      const value = opaque();
      const identity = transaction(db, () => {
        const identity = registerIdentity(db, owner, config, info, claims);
        if (!identity) return null;
        const {userId, candidate} = identity;
        const old = token(req, sessionCookie);
        if (old) db.prepare('DELETE FROM login_sessions WHERE token_hash=?').run(digest(old));
        db.prepare('DELETE FROM login_sessions WHERE expires_at<=?').run(clock());
        db.prepare('INSERT INTO login_sessions VALUES (?,?,?)').run(digest(value), userId, clock() + sessionAge);
        auditIdentity(db, userId, candidate ? 'candidate_login' : 'login');
        return identity;
      });
      if (!identity) return redirect(res, '/login?error=access', [cleared]);
      redirect(res, identity.candidate ? '/' : attempt.path, [cleared, cookie(sessionCookie, value, sessionAge)]);
    } catch (error) {
      // Never log provider responses, callback parameters, or tokens.
      redirect(res, error.status === 403 ? '/login?error=access' : '/login?error=failed', [cleared]);
    }
  }
  function logout(req, res) {
    checkWrite(req);
    const value = token(req, sessionCookie);
    if (value) transaction(db, () => {
      const row = db.prepare('DELETE FROM login_sessions WHERE token_hash=? RETURNING user_id').get(digest(value));
      if (row) auditIdentity(db, row.user_id, 'logout');
    });
    pending.delete(token(req, loginCookie));
    res.writeHead(204, {'Cache-Control':'no-store',
      'Set-Cookie':[cookie(sessionCookie, '', 0), cookie(loginCookie, '', 0)]});
    res.end();
  }
  return {session, checkWrite, begin, callback, logout};
}
