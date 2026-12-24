/**
 * Núcleo do Player Oficial.
 *
 * Modelo: só UMA tela (o "Player Oficial") cria o dispositivo do Spotify e faz o
 * som sair. Essa tela registra o device_id no servidor; a partir daí QUALQUER
 * tela controla o som chamando o servidor, que fala direto com a Web API do
 * Spotify apontando para o device oficial (play, pause, volume, pular).
 *
 * Fonte da verdade do "o que está tocando": queue_items.status = 'tocando'
 * (no máximo uma música no sistema inteiro). O Player Oficial só reporta
 * posição/pausa (para as outras telas mostrarem progresso) e avisa quando a
 * música acaba. Ele NUNCA decide sozinho o que tocar — isso é o que evita o
 * "volta ao começo" causado por várias telas disputando o play.
 *
 * player_state.deve_tocar = o que a equipe mandou (tocar/pausar); player_state.paused = o que
 * o player relata. Se devia tocar e o som caiu (rede, Spotify, aba), a tela oficial percebe e
 * pede /recover: a MESMA música volta de onde parou. Um relato nunca muda a intenção.
 */
const { query } = require('./db');
const { spotifyApi, resolveTrackUri } = require('./spotifyAuth');
const { periodoAgora } = require('./gymusic/periodos');
const { ehSexta } = require('./sexta/periodos');
const sexta = require('./sexta/pedidos');

const OFFLINE_APOS_MS = 45 * 1000; // sem sinal do player oficial há mais que isso = offline
const RETOMAR_SE_TOCAVA_HA_MS = 10 * 60 * 1000; // troca/recarga do oficial: continua a música se tocava há pouco
const IGNORAR_FIM_NOS_PRIMEIROS_MS = 8 * 1000; // um "acabou" logo após iniciar é estado velho do SDK
const MAX_PULOS_POR_AVANCO = 6; // músicas sem versão no Spotify que pulamos de uma vez

class PlayerError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const num = (v) => (v === null || v === undefined ? 0 : Number(v));

// ---------- Leitura de estado ----------

async function getState() {
  const { rows } = await query('SELECT * FROM player_state WHERE id = 1');
  if (rows[0]) return rows[0];
  await query('INSERT INTO player_state (id) VALUES (1) ON CONFLICT (id) DO NOTHING');
  const again = await query('SELECT * FROM player_state WHERE id = 1');
  return again.rows[0];
}

async function getCurrentItem() {
  const { rows } = await query(
    "SELECT * FROM queue_items WHERE status = 'tocando' ORDER BY atualizado_em DESC, id DESC LIMIT 1"
  );
  return rows[0] || null;
}

function isOnline(state, now = Date.now()) {
  return Boolean(state.owner_id && state.device_id && now - num(state.last_seen_em) < OFFLINE_APOS_MS);
}

/** Posição atual estimada: último reporte + tempo decorrido (se estiver tocando e online). */
function currentPositionMs(state, item, now = Date.now()) {
  const dur = num(state.duration_ms) || num(item && item.duracao_ms);
  const reported = num(state.reported_em);
  let pos = num(state.position_ms);
  if (!state.paused) {
    const ref = isOnline(state, now) ? now : Math.max(reported, num(state.last_seen_em));
    pos += Math.max(0, ref - reported);
  }
  if (dur > 0) pos = Math.min(pos, dur);
  return Math.max(0, Math.round(pos));
}

function itemView(r) {
  return {
    id: r.id,
    contextId: r.context_id,
    trackId: r.track_id,
    nome: r.nome,
    artista: r.artista,
    capaUrl: r.capa_url || null,
    duracaoMs: num(r.duracao_ms) || null,
    matricula: r.matricula || null,
    spotifyUri: r.spotify_uri || null,
  };
}

// ---------- Próxima música ----------

// Quais listas são playlists Gymusic e de Sexta muda quase nunca; guardado por 1 min para o
// /api/player (pesquisado a cada segundo por todas as telas) não gastar uma consulta a mais no banco.
const CACHE_LISTAS_MS = 60 * 1000;
let cacheListas = { em: 0, gymusic: null, sexta: null };
function mapas(rows, coluna) {
  const doTipo = rows.filter((r) => r[coluna]);
  return {
    porContexto: new Map(doTipo.map((r) => [r.id, r[coluna]])),
    porPeriodo: new Map(doTipo.map((r) => [r[coluna], r.id])),
  };
}
async function listasEspeciais() {
  if (Date.now() - cacheListas.em < CACHE_LISTAS_MS) return cacheListas;
  const { rows } = await query(
    'SELECT id, gymusic_periodo, sexta_periodo FROM contexts WHERE gymusic_periodo IS NOT NULL OR sexta_periodo IS NOT NULL'
  );
  cacheListas = { em: Date.now(), gymusic: mapas(rows, 'gymusic_periodo'), sexta: mapas(rows, 'sexta_periodo') };
  return cacheListas;
}

async function ehListaSexta(contextId) {
  return (await listasEspeciais()).sexta.porContexto.has(Number(contextId));
}

async function temPendente(contextId) {
  const { rows } = await query("SELECT id FROM queue_items WHERE context_id = $1 AND status = 'pendente' LIMIT 1", [contextId]);
  return Boolean(rows[0]);
}

/**
 * De qual lista vem a próxima música. Só as playlists Gymusic e as de Sexta trocam sozinhas;
 * qualquer outra lista continua nela mesma.
 *  - Na sexta: a Playlist de Sexta do período de agora (se tiver pedido na fila); sem pedido,
 *    a playlist Gymusic do período.
 *  - Nos outros dias: a playlist Gymusic do período de agora (se tiver música na fila).
 * A lista que já está tocando e é a certa para agora fica (na sexta, ela repete o que já tocou).
 */
async function contextoDaVez(contextId, now = new Date()) {
  const { gymusic, sexta } = await listasEspeciais();
  const atual = Number(contextId);
  if (!gymusic.porContexto.has(atual) && !sexta.porContexto.has(atual)) return contextId;
  const agora = periodoAgora(now);
  const alvos = ehSexta(now) ? [sexta.porPeriodo.get(agora), gymusic.porPeriodo.get(agora)] : [gymusic.porPeriodo.get(agora)];
  for (const alvo of alvos) {
    if (!alvo) continue;
    if (alvo === atual) return contextId;
    if (await temPendente(alvo)) return alvo;
  }
  return contextId;
}

async function validPending(id, contextId) {
  const { rows } = await query(
    "SELECT * FROM queue_items WHERE id = $1 AND context_id = $2 AND status = 'pendente'",
    [id, contextId]
  );
  return rows[0] || null;
}

/**
 * Qual música toca depois. No modo aleatório a escolha é guardada em
 * player_state.next_item_id, para o "Próxima" mostrado no painel ser exatamente
 * a que vai tocar. No sequencial é a pendente mais antiga.
 * Playlist de Sexta, numa sexta, sem pedido na fila: repete as que já tocaram hoje,
 * da que tocou há mais tempo para a mais recente (o reset das 23:59 arquiva as tocadas).
 */
async function pickNextItem(contextId, { exclude = [], now = new Date() } = {}) {
  const pendente = await pickPendingItem(contextId, { exclude });
  if (pendente) return pendente;
  if (!ehSexta(now) || !(await ehListaSexta(contextId))) return null;
  const { rows } = await query(
    `SELECT * FROM queue_items WHERE context_id = $1 AND status = 'tocada'
     ORDER BY atualizado_em ASC, id ASC LIMIT $2`,
    [contextId, exclude.length + 1]
  );
  return rows.find((r) => !exclude.includes(r.id)) || null;
}

async function pickPendingItem(contextId, { exclude = [] } = {}) {
  const { rows: ctxRows } = await query('SELECT aleatorio FROM contexts WHERE id = $1', [contextId]);
  if (!ctxRows[0]) return null;

  if (!ctxRows[0].aleatorio) {
    const { rows } = await query(
      `SELECT * FROM queue_items WHERE context_id = $1 AND status = 'pendente'
       ORDER BY criado_em ASC, id ASC LIMIT $2`,
      [contextId, exclude.length + 1]
    );
    return rows.find((r) => !exclude.includes(r.id)) || null;
  }

  const state = await getState();
  if (state.next_item_id && !exclude.includes(state.next_item_id)) {
    const kept = await validPending(state.next_item_id, contextId);
    if (kept) return kept;
  }
  if (state.next_item_id) {
    await query('UPDATE player_state SET next_item_id = NULL WHERE id = 1 AND next_item_id = $1', [
      state.next_item_id,
    ]);
  }

  const { rows: ids } = await query(
    "SELECT id FROM queue_items WHERE context_id = $1 AND status = 'pendente'",
    [contextId]
  );
  const candidates = ids.map((r) => r.id).filter((id) => !exclude.includes(id));
  if (!candidates.length) return null;
  const chosenId = candidates[Math.floor(Math.random() * candidates.length)];

  // Guarda só se ninguém guardou antes (duas telas consultando ao mesmo tempo)
  await query('UPDATE player_state SET next_item_id = $1 WHERE id = 1 AND next_item_id IS NULL', [chosenId]);
  const after = await getState();
  if (after.next_item_id && !exclude.includes(after.next_item_id)) {
    const stored = await validPending(after.next_item_id, contextId);
    if (stored) return stored;
  }
  return validPending(chosenId, contextId);
}

// ---------- Visão pública do player (o que as telas pesquisam) ----------

async function getView() {
  const now = Date.now();
  const state = await getState();
  const current = await getCurrentItem();
  const next = current ? await pickNextItem(await contextoDaVez(current.context_id)) : null;
  const online = isOnline(state, now);

  return {
    serverNow: now,
    ownerId: state.owner_id || null,
    deviceReady: Boolean(state.device_id),
    online,
    paused: current ? !state.deve_tocar || !online : true, // o que foi mandado (botão tocar/pausar)
    semSom: Boolean(current && online && state.deve_tocar && state.paused), // devia tocar, mas o som caiu
    deveTocar: Boolean(current && state.deve_tocar),
    positionMs: current ? currentPositionMs(state, current, now) : 0,
    durationMs: current ? num(state.duration_ms) || num(current.duracao_ms) : 0,
    volume: num(state.volume),
    nowPlaying: current ? itemView(current) : null,
    next: next ? itemView(next) : null,
  };
}

// ---------- Posse do Player Oficial ----------

async function claimOfficial(clientId) {
  const state = await getState();
  const now = Date.now();
  if (state.owner_id === clientId) {
    await query('UPDATE player_state SET last_seen_em = $1, atualizado_em = $1 WHERE id = 1', [now]);
    return;
  }
  // Novo dono: o device antigo deixa de valer (o novo registra o dele ao ficar pronto).
  // paused/posição ficam como estavam para a música poder continuar no novo player.
  await query(
    'UPDATE player_state SET owner_id = $1, device_id = NULL, next_item_id = NULL, atualizado_em = $2, last_seen_em = $2 WHERE id = 1',
    [clientId, now]
  );
}

async function releaseOfficial(clientId) {
  const state = await getState();
  if (state.owner_id !== clientId) return;
  const current = await getCurrentItem();
  const now = Date.now();
  const pos = current ? currentPositionMs(state, current, now) : 0;
  await query(
    `UPDATE player_state SET owner_id = NULL, device_id = NULL, paused = TRUE, deve_tocar = FALSE,
       position_ms = $1, reported_em = $2, atualizado_em = $2 WHERE id = 1`,
    [pos, now]
  );
}

async function isOfficial(clientId) {
  if (!clientId) return false;
  const state = await getState();
  return state.owner_id === clientId;
}

/**
 * A tela oficial avisa o device_id do player dela. Se a música estava tocando há
 * pouco (troca de tela oficial ou recarga da página), continua de onde parou.
 * `continuar`: a mesma página reconectou o player depois de uma queda; continua sempre.
 */
async function registerDevice(clientId, deviceId, { continuar = false } = {}) {
  const before = await getState();
  if (before.owner_id !== clientId) throw new PlayerError(403, 'Esta tela não é o Player Oficial.', 'nao_oficial');
  const now = Date.now();
  const current = await getCurrentItem();

  if (before.device_id === deviceId) {
    await query('UPDATE player_state SET last_seen_em = $1 WHERE id = 1', [now]);
    return { ok: true, retomou: false };
  }

  const tocavaHaPouco =
    Boolean(current) && before.deve_tocar && (continuar || now - num(before.reported_em) < RETOMAR_SE_TOCAVA_HA_MS);
  const posicao = current ? currentPositionMs({ ...before, last_seen_em: now }, current, now) : 0;

  await query(
    'UPDATE player_state SET device_id = $1, last_seen_em = $2, paused = TRUE, position_ms = $3, reported_em = $2 WHERE id = 1',
    [deviceId, now, posicao]
  );

  if (tocavaHaPouco) {
    try {
      await startItem(current, { positionMs: Math.max(0, posicao - 500) });
      return { ok: true, retomou: true };
    } catch (err) {
      if (!(err instanceof PlayerError)) throw err;
      // não conseguiu agora: deve_tocar continua ligado e a tela oficial insiste (/recover)
    }
  } else if (before.deve_tocar) {
    // parado há muito tempo (ex.: PC ligado no dia seguinte): não sai tocando sozinho
    await query('UPDATE player_state SET deve_tocar = FALSE WHERE id = 1');
  }
  return { ok: true, retomou: false };
}

/** Sinal de vida + (opcional) posição/pausa reportadas pelo player oficial. */
async function report(clientId, { deviceId, positionMs, durationMs, paused } = {}) {
  const state = await getState();
  if (state.owner_id !== clientId) throw new PlayerError(403, 'Esta tela não é o Player Oficial.', 'nao_oficial');
  const now = Date.now();
  const hasPosition = Number.isFinite(positionMs) && typeof paused === 'boolean';

  if (!hasPosition) {
    await query('UPDATE player_state SET last_seen_em = $1, device_id = COALESCE($2, device_id) WHERE id = 1', [
      now,
      deviceId || null,
    ]);
    return;
  }
  await query(
    `UPDATE player_state SET last_seen_em = $1, device_id = COALESCE($2, device_id),
       paused = $3, position_ms = $4, duration_ms = $5, reported_em = $1 WHERE id = 1`,
    [now, deviceId || null, paused, Math.max(0, Math.round(positionMs)), Math.max(0, Math.round(durationMs || 0))]
  );
}

// ---------- Comandos ao Spotify ----------

function requireDevice(state) {
  if (!state.owner_id) {
    throw new PlayerError(409, 'Nenhuma tela é o Player Oficial. Ligue o Player Oficial na tela que vai tocar o som.', 'sem_oficial');
  }
  if (!state.device_id) {
    throw new PlayerError(409, 'O Player Oficial ainda está carregando. Aguarde alguns segundos e tente de novo.', 'carregando');
  }
}

const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const motivoSpotify = (res) => (res.data && res.data.error && res.data.error.reason) || null;

function spotifyFailure(res, acao) {
  if (res.status === 404) {
    return new PlayerError(409, 'O Player Oficial está offline (a tela foi fechada ou recarregada). Abra a tela oficial e aguarde o player ficar pronto.', 'offline');
  }
  if (res.status === 401) return new PlayerError(409, 'A conexão com o Spotify expirou. Reconecte o Spotify.', 'auth');
  if (res.status === 403) {
    const premium = motivoSpotify(res) === 'PREMIUM_REQUIRED';
    return new PlayerError(
      403,
      premium
        ? 'O Spotify recusou o comando: a conta conectada precisa ser Premium.'
        : 'O Spotify recusou o comando neste momento. Tente de novo em instantes.',
      premium ? 'premium' : 'proibido'
    );
  }
  if (res.status === 429) {
    return new PlayerError(429, `O Spotify pediu um tempo${res.retryAfter ? ` (${res.retryAfter}s)` : ''}. Tente de novo em instantes.`, 'limite');
  }
  const detalhe = (res.data && res.data.error && res.data.error.message) || res.text || res.status;
  return new PlayerError(502, `O Spotify recusou o comando de ${acao}: ${detalhe}`, 'spotify');
}

async function spotifyCommand(method, path, args, acao) {
  let res = await spotifyApi(method, path, args);
  if (!res.ok) {
    registrarRecusa(res, acao, 1);
    if (res.status >= 500 || (res.status === 429 && (res.retryAfter || 1) <= 2)) {
      // o Spotify às vezes devolve 5xx logo após uma troca de faixa; uma segunda tentativa resolve
      await espera(res.status === 429 ? (res.retryAfter || 1) * 1000 : 600);
      res = await spotifyApi(method, path, args);
      if (!res.ok) registrarRecusa(res, acao, 2);
    }
  }
  if (!res.ok) throw spotifyFailure(res, acao);
  return res;
}

// Toda recusa do Spotify fica no log da Vercel: sem isso não há como saber por que o som parou
function registrarRecusa(res, acao, tentativa) {
  console.error(`[player] Spotify recusou "${acao}" (tentativa ${tentativa}): ${res.status} ${motivoSpotify(res) || ''} ${String(res.text || '').slice(0, 300)}`);
}

/**
 * Manda tocar `uri` no device oficial. O Spotify recusa (403/404) quando o device deixou de ser o
 * "ativo" da conta, mesmo com a tela aberta; nesse caso reativa o device e manda de novo.
 */
async function tocarNoDevice(deviceId, body) {
  const args = { query: { device_id: deviceId }, body };
  try {
    return await spotifyCommand('PUT', '/me/player/play', args, 'tocar');
  } catch (err) {
    if (!(err instanceof PlayerError) || !['proibido', 'offline'].includes(err.code)) throw err;
    const ativou = await spotifyApi('PUT', '/me/player', { body: { device_ids: [deviceId], play: false } });
    if (!ativou.ok) registrarRecusa(ativou, 'ativar device', 1);
    await espera(500);
    return spotifyCommand('PUT', '/me/player/play', args, 'tocar');
  }
}

async function wrapNotConnected(fn) {
  try {
    return await fn();
  } catch (err) {
    if (err && err.status === 409 && !(err instanceof PlayerError)) {
      throw new PlayerError(409, err.message, 'sem_spotify');
    }
    throw err;
  }
}

async function resolveItemUri(item) {
  if (item.spotify_uri) return item.spotify_uri;
  let uri = null;
  // Itens antigos guardavam o ID do Spotify (22 caracteres); os atuais vêm do Deezer
  if (item.track_id && /^[a-zA-Z0-9]{22}$/.test(item.track_id)) uri = `spotify:track:${item.track_id}`;
  else uri = await resolveTrackUri(item.nome, item.artista);
  if (uri) await query('UPDATE queue_items SET spotify_uri = $1 WHERE id = $2', [uri, item.id]);
  return uri;
}

async function markPlaying(item, { positionMs = 0 } = {}) {
  const now = Date.now();
  // Só existe UMA música tocando no sistema inteiro
  await query("UPDATE queue_items SET status = 'tocada', atualizado_em = $1 WHERE status = 'tocando' AND id <> $2", [
    now,
    item.id,
  ]);
  await query("UPDATE queue_items SET status = 'tocando', atualizado_em = $1 WHERE id = $2", [now, item.id]);
  await query(
    'UPDATE player_state SET paused = FALSE, deve_tocar = TRUE, position_ms = $1, duration_ms = $2, reported_em = $3, next_item_id = NULL WHERE id = 1',
    [positionMs, num(item.duracao_ms), now]
  );
  // Playlist de Sexta: começou a tocar numa sexta = o pedido do aluno saiu da fila (libera a vaga).
  // Retomar a mesma música (troca de tela oficial) não muda nada: o pedido já saiu.
  if (ehSexta(new Date(now)) && (await ehListaSexta(item.context_id))) {
    await sexta.marcarTocou(item.id, now);
  }
}

/** Manda o player oficial tocar esta música e só então atualiza o banco. */
async function startItem(item, { positionMs = 0 } = {}) {
  const state = await getState();
  requireDevice(state);

  let uri;
  try {
    uri = await resolveItemUri(item);
  } catch (err) {
    if (err && err.status === 429) {
      throw new PlayerError(429, 'O Spotify limitou as buscas por um momento. Tente de novo em instantes.', 'limite');
    }
    throw new PlayerError(502, `Falha ao procurar "${item.nome}" no Spotify: ${err.message}`, 'spotify');
  }
  if (!uri) {
    throw new PlayerError(404, `Não encontramos "${item.nome}" no catálogo do Spotify.`, 'sem_uri');
  }

  await wrapNotConnected(() =>
    tocarNoDevice(state.device_id, positionMs > 0 ? { uris: [uri], position_ms: Math.round(positionMs) } : { uris: [uri] })
  );

  await markPlaying(item, { positionMs });
  return { uri };
}

async function pauseDevice(state) {
  if (!state.device_id) return false;
  try {
    const res = await spotifyApi('PUT', '/me/player/pause', { query: { device_id: state.device_id } });
    return res.ok;
  } catch {
    return false;
  }
}

// ---------- Ações das telas ----------

async function playItem(itemId) {
  const { rows } = await query('SELECT * FROM queue_items WHERE id = $1', [itemId]);
  const item = rows[0];
  if (!item) throw new PlayerError(404, 'Item não encontrado.', 'nao_encontrado');
  if (item.status === 'removida') throw new PlayerError(409, 'Esta música foi removida da lista.', 'removida');
  await startItem(item);
  return itemView(item);
}

async function finishPlayback(current) {
  await query("UPDATE queue_items SET status = 'tocada', atualizado_em = $1 WHERE id = $2 AND status = 'tocando'", [
    Date.now(),
    current.id,
  ]);
  const state = await getState();
  await pauseDevice(state);
  await query(
    'UPDATE player_state SET paused = TRUE, deve_tocar = FALSE, position_ms = 0, duration_ms = 0, reported_em = $1, next_item_id = NULL WHERE id = 1',
    [Date.now()]
  );
}

/**
 * `current` acabou de sair de cena (terminou, foi pulada ou removida): toca a
 * próxima da mesma lista. Músicas sem versão no Spotify são puladas.
 * Sem próxima: encerra e pausa.
 */
async function playNextAfter(current, { revertTo = null } = {}) {
  const puladas = [];
  const exclude = [current.id];
  let recusadas = 0;
  try {
    const contextId = await contextoDaVez(current.context_id);
    for (let i = 0; i < MAX_PULOS_POR_AVANCO; i++) {
      const next = await pickNextItem(contextId, { exclude });
      if (!next) {
        if (recusadas) throw new PlayerError(502, 'O Spotify recusou a próxima música. Tentando de novo.', 'spotify');
        break;
      }
      try {
        await startItem(next);
        return { ok: true, tocando: itemView(next), puladas };
      } catch (err) {
        if (err instanceof PlayerError && err.code === 'sem_uri') {
          if (await ehListaSexta(next.context_id)) await sexta.semVersao(next.id); // sai da lista; o aluno vê "indisponível"
          else await query("UPDATE queue_items SET status = 'tocada', atualizado_em = $1 WHERE id = $2", [Date.now(), next.id]);
          puladas.push(next.nome);
          exclude.push(next.id);
          continue;
        }
        // Recusa que pode ser só desta faixa (o device já foi reativado): tenta uma outra antes de desistir.
        // A recusada continua na fila.
        if (err instanceof PlayerError && ['proibido', 'spotify'].includes(err.code) && recusadas === 0) {
          recusadas += 1;
          exclude.push(next.id);
          continue;
        }
        throw err;
      }
    }
  } catch (err) {
    // Falhou por motivo externo (offline, limite, auth): desfaz a saída de cena, se pedido,
    // para o painel não mostrar "nada tocando" enquanto o som ainda está tocando.
    if (revertTo) {
      await query(
        "UPDATE queue_items SET status = 'tocando', atualizado_em = $1 WHERE id = $2 AND status = 'tocada' AND atualizado_em = $3",
        [revertTo.originalAt, current.id, revertTo.claimedAt]
      );
    }
    throw err;
  }
  await finishPlayback(current);
  return { ok: true, fim: true, puladas };
}

/** Tira a música atual de cena de forma atômica; devolve null se outra ação chegou antes. */
async function claimCurrent(current) {
  const claimedAt = Date.now();
  const res = await query(
    "UPDATE queue_items SET status = 'tocada', atualizado_em = $1 WHERE id = $2 AND status = 'tocando'",
    [claimedAt, current.id]
  );
  return res.rowCount === 1 ? { claimedAt, originalAt: num(current.atualizado_em) } : null;
}

/** Botão "Pular" (qualquer tela). */
async function skip() {
  const current = await getCurrentItem();
  if (!current) throw new PlayerError(409, 'Não há música tocando agora.', 'nada_tocando');
  const claim = await claimCurrent(current);
  if (!claim) return { ok: true, ignorado: true };
  return playNextAfter(current, { revertTo: claim });
}

/**
 * O Player Oficial avisa que a música acabou ou está nos segundos finais (`early`).
 * Avanço antecipado sem próxima música NÃO encerra: a última música toca até o fim.
 */
async function trackEnded(itemId, { early = false, falhou = false } = {}) {
  const current = await getCurrentItem();
  if (!current || current.id !== Number(itemId)) return { ok: true, ignorado: true };
  if (!falhou && Date.now() - num(current.atualizado_em) < IGNORAR_FIM_NOS_PRIMEIROS_MS) return { ok: true, ignorado: true };
  // Faixa que o Spotify não consegue tocar, sem outra na fila: não encerra, a tela oficial continua tentando
  if (falhou && !(await pickNextItem(await contextoDaVez(current.context_id)))) return { ok: true, ignorado: true, semProxima: true };
  if (early) {
    const next = await pickNextItem(await contextoDaVez(current.context_id));
    if (!next) return { ok: true, ignorado: true, semProxima: true };
  }
  const claim = await claimCurrent(current);
  if (!claim) return { ok: true, ignorado: true };
  return playNextAfter(current, { revertTo: claim });
}

/**
 * Chamado depois que o status da música que estava tocando mudou por fora
 * (removida, marcada como tocada, devolvida à fila): avança o som.
 */
async function currentLeft(item) {
  try {
    return await playNextAfter(item);
  } catch (err) {
    // A música já saiu e a próxima não entrou agora: deixa a próxima "no ar" para a tela oficial insistir,
    // senão o painel fica em "Nada tocando" e o som nunca mais volta sozinho.
    const state = await getState();
    if (state.owner_id && state.deve_tocar) {
      const next = await pickNextItem(await contextoDaVez(item.context_id), { exclude: [item.id] });
      if (next) {
        await markPlaying(next);
        await query('UPDATE player_state SET paused = TRUE WHERE id = 1');
      }
    }
    throw err;
  }
}

/**
 * O Player Oficial percebeu que devia estar tocando e não está: toca a MESMA música de onde parou.
 * Não faz nada se, nesse meio-tempo, alguém pausou ou trocou de música.
 */
async function recover(itemId, { positionMs = 0, acao = 'recarregar', diag = null } = {}) {
  const state = await getState();
  const current = await getCurrentItem();
  if (!current || current.id !== Number(itemId) || !state.deve_tocar) return { ok: true, ignorado: true };
  const pos = Number.isFinite(positionMs) ? Math.max(0, positionMs) : 0;
  console.error(`[player] som caiu em "${current.nome}" aos ${Math.round(pos / 1000)}s; ação: ${acao}; ${JSON.stringify(diag || {}).slice(0, 500)}`);
  // 'continuar' e 'reconstruir' a própria tela oficial faz; aqui só fica o registro do motivo
  if (acao !== 'recarregar') return { ok: true, registrado: true };
  await startItem(current, { positionMs: pos });
  return { ok: true, retomou: true };
}

async function pause() {
  const state = await getState();
  requireDevice(state);
  const current = await getCurrentItem();
  const pos = current ? currentPositionMs(state, current) : 0;
  // A intenção vem antes do comando: senão a tela oficial veria a pausa como queda e religaria o som.
  await query('UPDATE player_state SET deve_tocar = FALSE WHERE id = 1');
  try {
    await wrapNotConnected(() =>
      spotifyCommand('PUT', '/me/player/pause', { query: { device_id: state.device_id } }, 'pausar')
    );
  } catch (err) {
    // Já parado, device fora do ar ou Spotify instável: a tela oficial lê a intenção e pausa o player dela
    if (!(err instanceof PlayerError) || !['proibido', 'offline', 'spotify', 'limite'].includes(err.code)) throw err;
  }
  await query('UPDATE player_state SET paused = TRUE, position_ms = $1, reported_em = $2 WHERE id = 1', [pos, Date.now()]);
}

async function resume() {
  const state = await getState();
  requireDevice(state);
  const current = await getCurrentItem();
  if (!current) throw new PlayerError(409, 'Não há música para continuar.', 'nada_tocando');
  const pos = currentPositionMs(state, current);

  // O som tinha caído (não foi pausa): "continuar" o player responde OK sem tocar nada; manda a música de novo.
  if (state.deve_tocar) {
    await startItem(current, { positionMs: pos });
    return;
  }

  try {
    await wrapNotConnected(() =>
      spotifyCommand('PUT', '/me/player/play', { query: { device_id: state.device_id } }, 'continuar')
    );
    await query('UPDATE player_state SET paused = FALSE, deve_tocar = TRUE, position_ms = $1, reported_em = $2 WHERE id = 1', [pos, Date.now()]);
  } catch (err) {
    // O device pode ter perdido a faixa carregada (ex.: tela recarregada): recomeça de onde parou
    if (err instanceof PlayerError && ['spotify', 'offline', 'proibido'].includes(err.code)) {
      await startItem(current, { positionMs: pos });
    } else {
      throw err;
    }
  }
}

async function setVolume(volumePercent) {
  const v = Math.round(Number(volumePercent));
  if (!Number.isFinite(v) || v < 0 || v > 100) {
    throw new PlayerError(400, 'volume_percent deve ser entre 0 e 100.', 'invalido');
  }
  await query('UPDATE player_state SET volume = $1 WHERE id = 1', [v]);
  const state = await getState();
  let aplicado = false;
  if (state.device_id) {
    try {
      const res = await spotifyApi('PUT', '/me/player/volume', {
        query: { volume_percent: v, device_id: state.device_id },
      });
      aplicado = res.ok;
    } catch {
      aplicado = false;
    }
  }
  // Mesmo se o Spotify não aplicou agora, a tela oficial lê o volume combinado e aplica sozinha.
  return { ok: true, volume: v, aplicado };
}

/** Lista excluída/esvaziada: se a música tocando era dela, para o som. */
async function stopIfPlayingInContext(contextId) {
  const current = await getCurrentItem();
  if (!current || current.context_id !== Number(contextId)) return false;
  const state = await getState();
  await pauseDevice(state);
  await query(
    'UPDATE player_state SET paused = TRUE, deve_tocar = FALSE, position_ms = 0, duration_ms = 0, reported_em = $1, next_item_id = NULL WHERE id = 1',
    [Date.now()]
  );
  return true;
}

module.exports = {
  PlayerError,
  getState,
  getCurrentItem,
  getView,
  claimOfficial,
  releaseOfficial,
  isOfficial,
  registerDevice,
  report,
  playItem,
  skip,
  trackEnded,
  recover,
  currentLeft,
  pause,
  resume,
  setVolume,
  stopIfPlayingInContext,
  // expostos para testes
  _internals: { pickNextItem, currentPositionMs, isOnline, contextoDaVez, limparCacheListas: () => { cacheListas.em = 0; } },
};
