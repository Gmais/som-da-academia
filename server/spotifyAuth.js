const { query } = require('./db');

const SPOTIFY_TIMEOUT_MS = 8000; // sem isso, uma chamada presa segurava o comando (e o som) até o limite da função

const SCOPES = [
  'streaming',
  'user-read-email',
  'user-read-private',
  'user-read-playback-state',
  'user-modify-playback-state',
  'playlist-modify-public',
  'playlist-modify-private',
  'playlist-read-private',
  'playlist-read-collaborative'
].join(' ');

function getRedirectUri() {
  const base = (process.env.PUBLIC_URL || 'http://localhost:3000').replace(/\/$/, '');
  return `${base}/api/spotify/callback`;
}

function getAuthorizeUrl(state) {
  const url = new URL('https://accounts.spotify.com/authorize');
  url.searchParams.set('client_id', process.env.SPOTIFY_CLIENT_ID);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('redirect_uri', getRedirectUri());
  url.searchParams.set('scope', SCOPES);
  url.searchParams.set('state', state);
  url.searchParams.set('show_dialog', 'true'); // Força a tela de login para trocar de conta
  return url.toString();
}

function basicAuthHeader() {
  const clientId = process.env.SPOTIFY_CLIENT_ID;
  const clientSecret = process.env.SPOTIFY_CLIENT_SECRET;
  return 'Basic ' + Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
}

async function exchangeCodeForToken(code) {
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      Authorization: basicAuthHeader(),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: getRedirectUri(),
    }).toString(),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Falha ao trocar code por token: ${res.status} ${text}`);
  }

  const data = await res.json();
  await saveTokens(data.access_token, data.refresh_token, data.expires_in);
  return data;
}

async function saveTokens(accessToken, refreshToken, expiresInSeconds) {
  const expiresAt = Date.now() + expiresInSeconds * 1000;
  await query(
    `INSERT INTO spotify_auth (id, access_token, refresh_token, expires_at)
     VALUES (1, $1, COALESCE($2, (SELECT refresh_token FROM spotify_auth WHERE id = 1)), $3)
     ON CONFLICT (id) DO UPDATE SET
       access_token = EXCLUDED.access_token,
       refresh_token = COALESCE(EXCLUDED.refresh_token, spotify_auth.refresh_token),
       expires_at = EXCLUDED.expires_at`,
    [accessToken, refreshToken || null, expiresAt]
  );
}

async function refreshAccessToken(refreshToken) {
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      Authorization: basicAuthHeader(),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    }).toString(),
    signal: AbortSignal.timeout(SPOTIFY_TIMEOUT_MS),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Falha ao renovar token: ${res.status} ${text}`);
  }

  const data = await res.json();
  await saveTokens(data.access_token, data.refresh_token, data.expires_in);
  return data.access_token;
}

/**
 * Retorna um access_token válido pra Authorization Code Flow (controle de
 * playback), renovando automaticamente se estiver perto de expirar.
 * Retorna null se a academia ainda não conectou a conta Spotify.
 */
async function getValidAccessToken({ forcar = false } = {}) {
  const { rows } = await query('SELECT * FROM spotify_auth WHERE id = 1');
  const row = rows[0];
  if (!row || !row.refresh_token) return null;

  const fiveMinutes = 5 * 60 * 1000;
  if (!forcar && row.access_token && Number(row.expires_at) > Date.now() + fiveMinutes) {
    return row.access_token;
  }

  try {
    return await refreshAccessToken(row.refresh_token);
  } catch (err) {
    // A renovação falhou, mas o token atual ainda vale por alguns minutos: a próxima chamada tenta de novo
    if (!forcar && row.access_token && Number(row.expires_at) > Date.now() + 10 * 1000) {
      console.error('[spotify] renovação do token falhou, usando o atual:', err.message);
      return row.access_token;
    }
    throw err;
  }
}

async function isConnected() {
  const { rows } = await query('SELECT refresh_token FROM spotify_auth WHERE id = 1');
  return Boolean(rows[0] && rows[0].refresh_token);
}

/**
 * Busca no catálogo do Spotify via Client Credentials (não precisa do
 * token do usuário) só pra resolver "nome + artista" -> URI exato do Spotify
 * no momento de tocar. limit <= 10, exigência das regras de Development Mode.
 */
let cachedAppToken = null;
let cachedAppTokenExpiresAt = 0;

async function getAppAccessToken() {
  if (cachedAppToken && Date.now() < cachedAppTokenExpiresAt - 5000) {
    return cachedAppToken;
  }
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      Authorization: basicAuthHeader(),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
    signal: AbortSignal.timeout(SPOTIFY_TIMEOUT_MS),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Falha ao autenticar app no Spotify: ${res.status} ${text}`);
  }
  const data = await res.json();
  cachedAppToken = data.access_token;
  cachedAppTokenExpiresAt = Date.now() + data.expires_in * 1000;
  return cachedAppToken;
}

function normalizeText(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Escolhe, entre os resultados do Spotify, o que melhor casa com "nome + artista"
 * vindos do catálogo (Deezer). Empates preferem a versão NÃO explícita (guardrail
 * de conteúdo) e depois a ordem original do Spotify (relevância).
 */
function pickBestTrack(items, nome, artista) {
  const n = normalizeText(nome);
  const a = normalizeText(artista);
  const scored = items.map((t, i) => {
    let score = 0;
    const tn = normalizeText(t.name);
    if (tn === n) score += 4;
    else if (tn && n && (tn.startsWith(n) || n.startsWith(tn))) score += 2;
    const artistMatch = (t.artists || []).some((x) => {
      const xa = normalizeText(x.name);
      return xa && a && (xa === a || a.includes(xa) || xa.includes(a));
    });
    if (artistMatch) score += 3;
    if (!t.explicit) score += 1.5;
    return { t, score, i };
  });
  scored.sort((x, y) => y.score - x.score || x.i - y.i);
  return scored[0] ? scored[0].t : null;
}

async function searchSpotify(q) {
  const token = await getAppAccessToken();
  const url = new URL('https://api.spotify.com/v1/search');
  url.searchParams.set('q', q);
  url.searchParams.set('type', 'track');
  url.searchParams.set('limit', '10'); // máximo permitido no Development Mode
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(SPOTIFY_TIMEOUT_MS),
  });
  if (!res.ok) {
    const text = await res.text();
    const err = new Error(`Falha na busca do Spotify: ${res.status} ${text}`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  return data.tracks?.items || [];
}

async function resolveTrackUri(nome, artista) {
  const clean = (s) => String(s || '').replace(/["]/g, ' ').trim();
  // 1) busca com filtros de campo (mais precisa); 2) busca livre como fallback
  let items = await searchSpotify(`track:"${clean(nome)}" artist:"${clean(artista)}"`);
  if (!items.length) items = await searchSpotify(`${clean(nome)} ${clean(artista)}`);
  const track = pickBestTrack(items, nome, artista);
  return track ? track.uri : null;
}

/**
 * Chamada genérica à Web API do Spotify com o token do usuário conectado.
 * Nunca lança por status HTTP — devolve { ok, status, data, text, retryAfter }
 * para o chamador decidir. Falha de rede ou demora vira status 503. Token recusado (401)
 * é renovado e a chamada repetida uma vez. Lança só se não houver token.
 */
async function spotifyApi(method, path, args = {}) {
  const res = await chamarSpotify(method, path, args);
  return res.status === 401 ? chamarSpotify(method, path, args, { forcar: true }) : res;
}

async function chamarSpotify(method, path, { query: qs, body } = {}, { forcar = false } = {}) {
  let token;
  try {
    token = await getValidAccessToken({ forcar });
  } catch (err) {
    console.error('[spotify] sem token válido:', err.message);
    return { ok: false, status: forcar ? 401 : 503, data: null, text: err.message, retryAfter: null };
  }
  if (!token) {
    const err = new Error('Spotify não conectado ainda.');
    err.status = 409;
    throw err;
  }
  const url = new URL(`https://api.spotify.com/v1${path}`);
  for (const [k, v] of Object.entries(qs || {})) {
    if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  }
  let res;
  let text;
  try {
    res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(SPOTIFY_TIMEOUT_MS),
    });
    text = await res.text();
  } catch (err) {
    return { ok: false, status: 503, data: null, text: `sem resposta do Spotify (${err.message})`, retryAfter: null };
  }
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* corpo não-JSON */ }
  return {
    ok: res.ok || res.status === 204,
    status: res.status,
    data,
    text,
    retryAfter: Number(res.headers.get('retry-after')) || null,
  };
}

module.exports = {
  getAuthorizeUrl,
  exchangeCodeForToken,
  getValidAccessToken,
  isConnected,
  resolveTrackUri,
  getAppAccessToken,
  spotifyApi,
  pickBestTrack,
};
