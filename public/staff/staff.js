'use strict';

/*
 * Painel do staff.
 *
 * Modelo: todas as telas leem o MESMO estado do servidor (GET /api/player) e controlam o som
 * chamando o servidor. Só a tela marcada como "Player Oficial" cria o player do Spotify
 * (Web Playback SDK) e faz o som sair; ela apenas reporta posição/pausa e avisa quando a
 * música está acabando. Ela nunca decide sozinha o que tocar — por isso não há mais
 * disputa entre telas nem música "voltando ao começo".
 *
 * Layout: biblioteca (todas as listas) | lista aberta | ferramentas (adicionar, QR code).
 */

const CFG = {
  POLL_PLAYER_MS: 3000,    // estado do player (música atual, próxima, posição, volume, quem é o oficial)
  POLL_QUEUE_MS: 15000,    // listas de músicas
  POLL_SPOTIFY_MS: 20000,  // conexão com a conta Spotify
  TICK_MS: 1000,           // progresso na tela + (no oficial) leitura do SDK
  REPORT_MS: 4000,         // o oficial reporta posição/sinal de vida ao servidor
  ANTECIPAR_FIM_MS: 5000,  // passa para a próxima faltando 5s (evita o silêncio entre músicas). 0 = só no fim.
  MIN_DURACAO_ANTECIPAR_MS: 20000,
  // Vigia do som (tela oficial): devia tocar e não está tocando
  QUEDA_TOLERANCIA_MS: 4000,    // espera normal de uma troca de faixa; passou disso, é queda
  TRAVADA_MS: 15000,            // "tocando" com a posição parada (sem internet)
  CARREGANDO_MS: 20000,         // o SDK está baixando a música: mandar de novo jogaria fora o que já baixou
  SOM_FIRME_MS: 20000,          // só depois disto tocando direto a queda é dada como resolvida
  FIM_MARGEM_MS: 8000,          // parou a menos disso do fim = a música acabou; antes disso = caiu
  RELIGAR_ESPERAS_MS: [4000, 6000, 8000, 8000, 10000, 20000, 30000], // entre uma tentativa e outra
  SEM_DEVICE_MS: 15000,         // player desconectado há mais que isso: cria outro
};

const NOME_LISTA_PEDIDOS = 'Pedidos de Alunos';
const ICONS = '/shared/icons.svg';
const CORES_LISTA = ['#FF8A2A', '#F43F5E', '#A855F7', '#6366F1', '#3B82F6', '#06B6D4', '#10B981', '#84CC16', '#EAB308', '#78716C'];
const CORES_ESTILO = ['#FF8A2A', '#60A5FA', '#34D399', '#F472B6', '#A78BFA', '#FBBF24', '#22D3EE', '#F87171'];

const $ = (id) => document.getElementById(id);
const workspaceEl = $('workspace');
const libraryEl = $('library');
const libCountEl = $('lib-count');
const libFilterInput = $('lib-filter');
const detailEl = $('detail');
const detailHead = $('detail-head');
const detailGymusic = $('detail-gymusic');
const tracksEl = $('tracks');
const trackFilterInput = $('track-filter');
const clockEl = $('clock');
const qrImg = $('qr-img');
const addContextSelect = $('add-context-select');
const addSearchInput = $('add-search-input');
const addResultsEl = $('add-results');
const importTextArea = $('import-text-area');
const importTextBtn = $('import-text-btn');
const importTextStatus = $('import-text-status');
const connEl = $('conn');
const connTextEl = $('conn-text');
const officialBtn = $('official-player-btn');
const officialSubEl = $('official-sub');
const settingsBtn = $('settings-btn');
const alertEl = $('alert');
const volumeSlider = $('volume-slider');
const volumeValueEl = $('volume-value');
const volumeIconEl = $('volume-icon');
const volumeMuteBtn = $('volume-mute');
const nowPlayingEl = $('now-playing');
const toastsEl = $('toasts');
const menuEl = $('menu');
const modalEl = $('modal');

// ---------------------------------------------------------------- utilidades

function escapeHtml(v) {
  return String(v === null || v === undefined ? '' : v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function icon(name, cls = '') {
  return `<svg class="icon ${cls}" aria-hidden="true"><use href="${ICONS}#${name}"/></svg>`;
}

const EQ_HTML = '<span class="eq" aria-hidden="true"><span></span><span></span><span></span><span></span></span>';

// sem acento e em minúsculas, para os filtros
function normalize(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

function fmtDuration(ms) {
  if (!ms) return '--:--';
  return fmtClockMs(ms);
}

function fmtClockMs(ms) {
  const totalSec = Math.max(0, Math.floor(Number(ms) / 1000));
  return `${Math.floor(totalSec / 60)}:${String(totalSec % 60).padStart(2, '0')}`;
}

// duração total de uma fila: "42 min", "5 h 12 min"
function fmtLong(ms) {
  const min = Math.round(ms / 60000);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Avisos rápidos. tipo 'erro' fica mais tempo; opts.action = { label, fn } mostra um botão (ex.: Desfazer).
function toast(msg, tipo = 'ok', opts = {}) {
  const el = document.createElement('div');
  el.className = tipo === 'erro' ? 'toast toast--error' : 'toast';
  el.setAttribute('role', tipo === 'erro' ? 'alert' : 'status');
  el.innerHTML = `${icon(tipo === 'erro' ? 'alert' : 'check')}<div class="toast__msg"></div>`;
  el.querySelector('.toast__msg').textContent = msg;
  const dismiss = () => {
    if (!el.isConnected) return;
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), 200);
  };
  if (opts.action) {
    const b = document.createElement('button');
    b.className = 'toast__action';
    b.textContent = opts.action.label;
    b.addEventListener('click', () => { dismiss(); opts.action.fn(); });
    el.appendChild(b);
  }
  toastsEl.appendChild(el);
  while (toastsEl.children.length > 3) toastsEl.firstElementChild.remove();
  setTimeout(dismiss, opts.duration || (tipo === 'erro' ? 7000 : opts.action ? 7000 : 4500));
  return dismiss;
}

// Nunca lança: erro de rede vira { ok:false, status:0 }
async function api(method, url, body) {
  try {
    // Sem limite, um pedido preso (Wi-Fi que caiu) travava as consultas e o avanço para sempre
    const limite = /gymusic|mass-import|\/context\//.test(url) ? 90000 : 20000;
    const res = await fetch(url, {
      method,
      signal: window.AbortSignal && AbortSignal.timeout ? AbortSignal.timeout(limite) : undefined,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    let data = null;
    try { data = await res.json(); } catch { /* corpo vazio */ }
    return { ok: res.ok, status: res.status, data: data || {} };
  } catch {
    return { ok: false, status: 0, data: { erro: 'Sem conexão com o servidor.' } };
  }
}

// ------------------------------------------------- identidade desta tela

const CHANNEL_NAME = 'sda_official_player';
const channel = 'BroadcastChannel' in window ? new BroadcastChannel(CHANNEL_NAME) : null;

function newClientId() {
  return (window.crypto && crypto.randomUUID && crypto.randomUUID()) || `c-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

// Identifica esta aba (sobrevive a recarregar; não é compartilhada entre abas)
function readClientId() {
  try {
    let id = sessionStorage.getItem('sda_client_id');
    if (!id) {
      id = newClientId();
      sessionStorage.setItem('sda_client_id', id);
    }
    return id;
  } catch {
    return newClientId();
  }
}

let clientId = readClientId();

if (channel) {
  channel.addEventListener('message', (ev) => {
    const m = ev.data || {};
    if (m.t === 'whois' && m.id === clientId) channel.postMessage({ t: 'iam', id: clientId });
    if (m.t === 'changed') pollPlayer(true);
  });
}

// "Duplicar aba" copia o sessionStorage — duas abas com o mesmo id se achariam, as duas, Player Oficial.
async function ensureUniqueClientId() {
  if (!channel) return;
  let clash = false;
  const onMsg = (ev) => {
    if (ev.data && ev.data.t === 'iam' && ev.data.id === clientId) clash = true;
  };
  channel.addEventListener('message', onMsg);
  channel.postMessage({ t: 'whois', id: clientId });
  await sleep(250);
  channel.removeEventListener('message', onMsg);
  if (clash) {
    clientId = newClientId();
    try { sessionStorage.setItem('sda_client_id', clientId); } catch { /* sem storage */ }
  }
}

// Lista aberta nesta aba (sobrevive a recarregar)
function readSavedView() {
  try {
    const n = Number(sessionStorage.getItem('gm_view'));
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

function saveView(id) {
  try {
    if (id) sessionStorage.setItem('gm_view', String(id));
    else sessionStorage.removeItem('gm_view');
  } catch { /* sem storage */ }
}

// ------------------------------------------------------------------ estado

let spotifyChecked = false;
let spotifyConnected = false;
let sdkReady = Boolean(window.__sdkReady);
let spotifyPlayer = null;   // Spotify.Player — só existe na tela oficial
let sdkDeviceId = null;
let playerError = null;     // mensagem de erro do SDK nesta tela
let playerErrorReconnect = false; // o erro se resolve reconectando a conta
let isOfficial = false;
let officialOwnerId = null;

let snap = null;            // último GET /api/player + quando chegou (performance.now)
let lastQueue = null;       // último GET /api/queue
let viewingContextId = null; // null = lista padrão (Pedidos de Alunos)
let booted = false;

let libFilter = '';         // filtro da biblioteca
let trackFilter = '';       // busca dentro da lista aberta
let playedOpen = false;     // seção "Já tocadas" aberta
// Listas grandes (há listas com 800+ músicas) entram em blocos: abrir e redesenhar fica leve
const ROW_PAGE = 150;
let pendLimit = ROW_PAGE;
let playedLimit = ROW_PAGE;
let moreObserver = null;
let gymusicOpen = false;    // detalhes do perfil da playlist Gymusic abertos

const curatingContexts = new Set(); // playlists Gymusic com "Atualizar pelo perfil" em andamento
const clearingContexts = new Set(); // listas cujo "Excluir todas" está em andamento

function contextKind(ctx) {
  if (ctx.sexta_periodo) return 'sexta';
  if (ctx.gymusic_periodo) return 'gymusic';
  if (ctx.nome === NOME_LISTA_PEDIDOS) return 'pedidos';
  return 'lista';
}

const KIND_ICON = { gymusic: 'sparkles', sexta: 'calendar', pedidos: 'users', lista: 'list' };
// Grupos da biblioteca e do "Adicionar em", nesta ordem (também é a ordem salva ao mover uma lista)
const KIND_GROUPS = [['gymusic', 'Playlists Gymusic'], ['sexta', 'Playlists de Sexta'], ['pedidos', 'Alunos'], ['lista', 'Minhas listas']];

function isSextaItem(item) {
  const ctx = item && findContext(Number(item.contextId ?? item.context_id));
  return Boolean(ctx && ctx.sexta_periodo);
}

function findContext(id) {
  return lastQueue ? lastQueue.contexts.find((c) => c.id === id) || null : null;
}

function viewingCtx() {
  return lastQueue ? findContext(lastQueue.viewingContextId) : null;
}

// ------------------------------------------------------- estado do player

function snapPositionMs() {
  if (!snap || !snap.nowPlaying) return 0;
  let pos = Number(snap.positionMs) || 0;
  if (!snap.paused && !snap.semSom) pos += performance.now() - snap.at;
  const dur = snap.durationMs || snap.nowPlaying.duracaoMs || 0;
  return dur > 0 ? Math.min(pos, dur) : pos;
}

let pollInFlight = null;
// fresh = true: depois de uma ação, uma consulta já em andamento pode trazer o estado de ANTES dela.
function pollPlayer(fresh = false) {
  if (pollInFlight) {
    return fresh ? pollInFlight.then(() => pollPlayer()) : pollInFlight;
  }
  pollInFlight = (async () => {
    const r = await api('GET', '/api/player');
    if (r.ok) applyPlayer(r.data);
    return r.ok ? r.data : null;
  })().finally(() => { pollInFlight = null; });
  return pollInFlight;
}

function applyPlayer(data) {
  const prevId = snap && snap.nowPlaying ? snap.nowPlaying.id : null;
  snap = { ...data, at: performance.now() };
  officialOwnerId = data.ownerId || null;

  const nowOfficial = officialOwnerId === clientId;
  if (nowOfficial !== isOfficial) {
    isOfficial = nowOfficial;
    applyOfficialRole();
  }

  const curId = data.nowPlaying ? data.nowPlaying.id : null;
  if (curId !== prevId) {
    advancingFor = null;            // música nova: libera um novo "acabou"
    zerarQueda();
    if (booted) loadQueue();        // os status nas listas mudaram
  }

  renderPlayer();
  renderStatus();
  renderVolume();
  renderLibrary();
  renderDetailHead();
  renderRowStates();
  syncOfficialVolume();
}

// ------------------------------------------------------------ renderização: player

function setCover(img, url) {
  if (url) {
    if (img.getAttribute('src') !== url) img.src = url;
    img.hidden = false;
  } else {
    img.removeAttribute('src');
    img.hidden = true;
  }
}

function renderPlayer() {
  const np = snap && snap.nowPlaying;
  nowPlayingEl.dataset.state = !np ? 'idle' : snap.paused ? 'paused' : 'playing';
  for (const id of ['now-playing-toggle', 'now-playing-skip', 'now-playing-delete']) $(id).disabled = !np;

  const sourceBtn = $('now-playing-source');
  if (!np) {
    $('now-playing-label').textContent = 'Nada tocando';
    $('now-playing-title').textContent = 'Escolha uma lista e toque uma música';
    $('now-playing-artist').textContent = '';
    sourceBtn.hidden = true;
    setCover($('now-playing-cover'), null);
    $('now-playing-toggle-icon').setAttribute('href', `${ICONS}#play`);
    $('now-playing-progress').style.width = '0%';
    $('now-playing-time').textContent = '0:00';
    $('now-playing-duration').textContent = '0:00';
    $('now-playing-next-delete').hidden = true;
    return;
  }

  $('now-playing-title').textContent = np.nome || '—';
  $('now-playing-artist').textContent = np.artista || '—';
  setCover($('now-playing-cover'), np.capaUrl);

  const label = snap.paused ? (snap.online || !snap.ownerId ? 'Pausada' : 'Player Oficial offline') : snap.semSom ? 'O som caiu, religando…' : 'Tocando agora';
  $('now-playing-label').textContent = label;
  $('now-playing-toggle-icon').setAttribute('href', `${ICONS}#${snap.paused ? 'play' : 'pause'}`);
  $('now-playing-toggle').title = snap.paused ? 'Continuar' : 'Pausar';

  const fonte = findContext(np.contextId);
  sourceBtn.hidden = !fonte;
  if (fonte) {
    sourceBtn.textContent = `· ${fonte.nome}`;
    sourceBtn.dataset.contextId = String(fonte.id);
  }

  const next = snap.next;
  $('now-playing-next-title').textContent = next ? next.nome : 'Fim da lista';
  $('now-playing-next-artist').textContent = next ? next.artista : 'depois desta, o som para';
  setCover($('now-playing-next-cover'), next && next.capaUrl);
  $('now-playing-next-delete').hidden = !next;

  updateProgressUi();
}

function updateProgressUi() {
  if (!snap || !snap.nowPlaying) return;
  const dur = snap.durationMs || snap.nowPlaying.duracaoMs || 0;
  const pos = snapPositionMs();
  const pct = dur > 0 ? Math.min(100, (pos / dur) * 100) : 0;

  $('now-playing-progress').style.width = `${pct}%`;
  $('now-playing-time').textContent = fmtClockMs(pos);
  $('now-playing-duration').textContent = dur ? fmtClockMs(dur) : '--:--';

  const fill = document.getElementById(`progress-${snap.nowPlaying.id}`);
  if (fill) fill.style.width = `${pct}%`;
}

// Estado da música tocando e da próxima nas linhas da lista, sem redesenhar a lista
function renderRowStates() {
  const paused = Boolean(snap && snap.paused);
  const playingRow = tracksEl.querySelector('.track.is-playing');
  if (playingRow) {
    const use = playingRow.querySelector('[data-row-icon]');
    if (use) use.setAttribute('href', `${ICONS}#${paused ? 'play' : 'pause'}`);
    const eq = playingRow.querySelector('.eq');
    if (eq) eq.classList.toggle('eq--paused', paused);
  }

  const nextId = snap && snap.next ? String(snap.next.id) : null;
  const prevNext = tracksEl.querySelector('.track.is-next');
  if (prevNext && prevNext.dataset.id !== nextId) prevNext.classList.remove('is-next');
  if (nextId) {
    const row = tracksEl.querySelector(`.track[data-id="${nextId}"]`);
    if (row) row.classList.add('is-next');
  }
}

// --------------------------------------------- renderização: conexão e Player Oficial

function renderStatus() {
  let connState;
  let connText;
  if (!spotifyChecked) { connState = 'checking'; connText = 'Verificando Spotify…'; }
  else if (!spotifyConnected) { connState = 'off'; connText = 'Spotify desconectado'; }
  else { connState = 'ok'; connText = 'Spotify conectado'; }
  connEl.dataset.state = connState;
  connTextEl.textContent = connText;
  connEl.title = connText;

  let sub;
  if (isOfficial) sub = playerError ? 'erro no player' : sdkDeviceId ? 'o som sai desta tela' : 'carregando o player…';
  else if (officialOwnerId) sub = snap && snap.online ? 'o som sai de outra tela' : snap && !snap.deviceReady ? 'outra tela carregando…' : 'outra tela, offline';
  else sub = 'nenhuma tela tocando';
  officialBtn.setAttribute('aria-checked', String(isOfficial));
  officialSubEl.textContent = sub;

  renderAlert();
}

let alertSig = '';
function renderAlert() {
  let a = null;
  if (!spotifyChecked) {
    a = null;
  } else if (!spotifyConnected) {
    a = {
      kind: 'warn',
      text: '<strong>O Spotify não está conectado.</strong> Conecte a conta Premium da academia para o som tocar.',
      actions: [{ label: 'Conectar Spotify', href: '/api/spotify/login' }],
    };
  } else if (isOfficial) {
    if (playerError) {
      a = { kind: 'danger', text: playerError, actions: playerErrorReconnect ? [{ label: 'Reconectar Spotify', href: '/api/spotify/login' }] : [] };
    } else if (precisaClique) {
      a = {
        kind: 'danger',
        text: '<strong>O navegador bloqueou o som.</strong> Clique em qualquer lugar desta tela para liberar.',
        actions: [{ label: 'Liberar o som', act: 'liberar-som' }], // o próprio clique (pointerdown) libera
      };
    } else if (queda.tentativas > 0) {
      a = { kind: 'warn', text: '<strong>O som caiu e está sendo religado sozinho.</strong> Se demorar, confira a internet deste computador e se ninguém está usando a conta Spotify da academia em outro aparelho.' };
    } else if (!sdkDeviceId) {
      a = { kind: 'info', icon: 'info', text: 'Carregando o player do Spotify nesta tela…' };
    }
  } else if (officialOwnerId) {
    if (snap && snap.online) a = null;
    else if (snap && !snap.deviceReady) a = { kind: 'info', icon: 'info', text: 'O Player Oficial está carregando em outra tela…' };
    else {
      a = {
        kind: 'warn',
        text: '<strong>O Player Oficial está offline:</strong> a tela que toca o som foi fechada ou recarregada. Abra essa tela de novo ou passe o som para esta.',
        actions: [{ label: 'Tocar nesta tela', act: 'official-on' }],
      };
    }
  } else {
    a = {
      kind: 'warn',
      text: '<strong>Nenhuma tela está tocando o som.</strong> Ligue o Player Oficial na tela conectada à caixa de som.',
      actions: [{ label: 'Tocar nesta tela', act: 'official-on' }],
    };
  }

  const sig = JSON.stringify(a);
  if (sig === alertSig) return;
  alertSig = sig;
  alertEl.hidden = !a;
  if (!a) return;
  alertEl.dataset.kind = a.kind;
  $('alert-icon').setAttribute('href', `${ICONS}#${a.icon || 'alert'}`);
  $('alert-text').innerHTML = a.text;
  $('alert-actions').innerHTML = (a.actions || [])
    .map((act) => act.href
      ? `<a class="btn btn--primary btn--sm" href="${act.href}">${escapeHtml(act.label)}</a>`
      : `<button class="btn btn--primary btn--sm" data-alert-act="${act.act}">${escapeHtml(act.label)}</button>`)
    .join('');
}

alertEl.addEventListener('click', (e) => {
  const b = e.target.closest('[data-alert-act]');
  if (b && b.dataset.alertAct === 'official-on' && !isOfficial) toggleOfficial();
});

// ------------------------------------------------------------ renderização: biblioteca

function ctxMeta(ctx) {
  const parts = [`${ctx.naFila} na fila`];
  if (ctx.gymusic_periodo || ctx.sexta_periodo) parts.push(`${ctx.hora_inicio}–${ctx.hora_fim}`);
  if (ctx.aleatorio) parts.push('aleatório');
  return parts.join(' · ');
}

let libSig = '';
function renderLibrary(force) {
  if (!lastQueue) return;
  const playingCtx = snap && snap.nowPlaying ? snap.nowPlaying.contextId : null;
  const paused = Boolean(snap && snap.paused);
  const sig = JSON.stringify([lastQueue.contexts, lastQueue.viewingContextId, playingCtx, paused, libFilter]);
  if (!force && sig === libSig) return;
  libSig = sig;

  const f = normalize(libFilter);
  const contexts = lastQueue.contexts.filter((c) => !f || normalize(c.nome).includes(f));
  const item = (ctx) => {
    const kind = contextKind(ctx);
    const selected = ctx.id === lastQueue.viewingContextId;
    const playing = ctx.id === playingCtx;
    let end = '';
    if (playing) end = `<span class="eq ${paused ? 'eq--paused' : ''}" title="${paused ? 'Pausada' : 'Tocando agora'}"><span></span><span></span><span></span><span></span></span>`;
    else if (kind === 'pedidos' && ctx.naFila) end = `<span class="badge tnum" title="${ctx.naFila} na fila">${ctx.naFila}</span>`;
    return `
      <button class="lib-item ${selected ? 'is-selected' : ''} ${playing ? 'is-playing' : ''}" data-open="${ctx.id}" style="--c:${escapeHtml(ctx.cor)}" ${selected ? 'aria-current="true"' : ''}>
        <span class="lib-item__art">${icon(KIND_ICON[kind])}</span>
        <span class="lib-item__text">
          <span class="lib-item__name">${escapeHtml(ctx.nome)}</span>
          <span class="lib-item__meta tnum">${escapeHtml(ctxMeta(ctx))}</span>
        </span>
        <span class="lib-item__end">${end}</span>
      </button>`;
  };

  const html = KIND_GROUPS
    .map(([kind, title]) => {
      const items = contexts.filter((c) => contextKind(c) === kind);
      return items.length ? `<div class="lib-group"><h3 class="lib-group__title">${title}</h3>${items.map(item).join('')}</div>` : '';
    })
    .join('');
  libraryEl.innerHTML = html || `<div class="lib-empty">Nenhuma lista com “${escapeHtml(libFilter)}”.</div>`;
  libCountEl.textContent = String(lastQueue.contexts.length);
}

// ------------------------------------------------------------ renderização: lista aberta

let headSig = '';
function renderDetailHead(force) {
  const ctx = viewingCtx();
  if (!ctx) { detailHead.innerHTML = ''; headSig = ''; return; }
  const items = lastQueue.items;
  const pend = items.filter((i) => i.status === 'pendente');
  const played = items.filter((i) => i.status === 'tocada').length;
  const totalMs = items.filter((i) => i.status !== 'tocada').reduce((s, i) => s + (Number(i.duracao_ms) || 0), 0);
  const playingHere = Boolean(snap && snap.nowPlaying && snap.nowPlaying.contextId === ctx.id);
  const paused = Boolean(snap && snap.paused);
  const sig = JSON.stringify([ctx, pend.length, played, totalMs, playingHere, paused]);
  if (!force && sig === headSig) return;
  headSig = sig;

  const kind = contextKind(ctx);
  const eyebrow = kind === 'gymusic'
    ? `${icon('sparkles', 'icon--sm')} Playlist automática · ${escapeHtml(ctx.hora_inicio)}–${escapeHtml(ctx.hora_fim)}`
    : kind === 'sexta'
      ? `${icon('calendar', 'icon--sm')} Pedidos pelo GymFit · sextas, ${escapeHtml(ctx.hora_inicio)}–${escapeHtml(ctx.hora_fim)}`
    : kind === 'pedidos'
      ? `${icon('qr', 'icon--sm')} Sugestões dos alunos pelo QR code`
      : `${icon('list', 'icon--sm')} Lista`;

  const meta = [`<span><strong class="tnum">${ctx.naFila}</strong> na fila</span>`];
  if (played) meta.push(`<span class="tnum">${played} já ${played === 1 ? 'tocada' : 'tocadas'} hoje</span>`);
  if (totalMs) meta.push(`<span class="tnum">${fmtLong(totalMs)} de música</span>`);

  const playBtn = playingHere
    ? `<button class="btn btn--primary" data-list-toggle>${icon(paused ? 'play' : 'pause', 'icon--sm')} ${paused ? 'Continuar' : 'Pausar'}</button>`
    : `<button class="btn btn--primary" data-play-list ${pend.length ? '' : 'disabled'} title="${ctx.aleatorio ? 'Toca uma música sorteada desta lista' : 'Toca a primeira música da fila'}">${icon('play', 'icon--sm')} Tocar lista</button>`;

  detailHead.innerHTML = `
    <div class="detail__art" style="--c:${escapeHtml(ctx.cor)}">${icon(KIND_ICON[kind])}</div>
    <div class="detail__info">
      <div class="detail__eyebrow">${eyebrow}</div>
      <h1 class="detail__title">${escapeHtml(ctx.nome)}</h1>
      <div class="detail__meta">${meta.join('')}</div>
    </div>
    <div class="detail__actions">
      ${playBtn}
      <button class="toggle-chip" data-random-context="${ctx.id}" aria-pressed="${ctx.aleatorio ? 'true' : 'false'}"
              title="Tocar as músicas desta lista em ordem aleatória (vale para todas as telas)">${icon('shuffle', 'icon--sm')} Aleatório</button>
      <button class="btn btn--secondary btn--icon" data-list-menu="${ctx.id}" aria-haspopup="menu" aria-expanded="false" title="Mais opções da lista">
        ${icon('more')}<span class="visually-hidden">Mais opções da lista</span>
      </button>
    </div>`;
}

// Quadro das playlists Gymusic: o perfil do período que montou a lista e o botão para atualizar.
let gmSig = '';
function renderGymusic(force) {
  const ctx = viewingCtx();
  if (!ctx || !ctx.gymusic_periodo) {
    if (gmSig) { detailGymusic.innerHTML = ''; gmSig = ''; }
    return;
  }
  const curating = curatingContexts.has(ctx.id);
  const sig = JSON.stringify([ctx.id, ctx.gymusic_info, curating, gymusicOpen]);
  if (!force && sig === gmSig) return;
  gmSig = sig;

  const info = ctx.gymusic_info;
  const btn = `<button class="btn btn--secondary btn--sm" data-gymusic-update="${escapeHtml(ctx.gymusic_periodo)}" data-ctx="${ctx.id}" ${curating ? 'disabled' : ''}
      title="Lê o perfil de quem treina neste período no GymFit e completa a playlist (nada é apagado; música excluída não volta)">
      ${icon('refresh', 'icon--sm')} ${curating ? 'Atualizando… (até 1 min)' : 'Atualizar pelo perfil'}</button>`;

  if (!info) {
    detailGymusic.innerHTML = `
      <div class="gm"><div class="gm__head">
        <div class="gm__toggle" style="cursor:default"><span class="gm__icon">${icon('sparkles')}</span>
          <span class="gm__head-text"><strong>Montada pelo perfil de quem treina neste período</strong><span>Ainda não foi montada. Use "Atualizar pelo perfil".</span></span></div>
        ${btn}
      </div></div>`;
    return;
  }

  const real = info.fonte === 'gymfit';
  const resumo = [
    `${Math.round(info.feminino_pct)}% mulheres`,
    info.idade_mediana != null ? `idade mediana ${info.idade_mediana}` : null,
    `${info.total} de ${info.alvo} músicas`,
  ].filter(Boolean).join(' · ');

  const estilos = (info.estilos || []).filter((e) => e.pct > 0);
  const bar = estilos.map((e, i) => `<span style="width:${e.pct}%;background:${CORES_ESTILO[i % CORES_ESTILO.length]}" title="${escapeHtml(e.nome)} ${e.pct}%"></span>`).join('');
  const legend = estilos
    .filter((e) => e.pct >= 3)
    .map((e) => `<li><i style="background:${CORES_ESTILO[estilos.indexOf(e) % CORES_ESTILO.length]}"></i>${escapeHtml(e.nome)} <b>${e.pct}%</b></li>`)
    .join('');
  const quando = new Date(info.atualizado_em).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
  const renovada = info.renovado_em ? ` Última renovação: ${new Date(info.renovado_em).toLocaleDateString('pt-BR')}.` : '';
  const completo = Math.min(100, Math.round((info.total / (info.alvo || 1)) * 100));

  detailGymusic.innerHTML = `
    <div class="gm">
      <div class="gm__head">
        <button class="gm__toggle" data-gm-toggle aria-expanded="${gymusicOpen}">
          <span class="gm__icon">${icon('sparkles')}</span>
          <span class="gm__head-text">
            <strong>Perfil do período: ${escapeHtml(resumo)}</strong>
            <span>${real ? `GymFit · últimos ${info.dias} dias${info.visitas ? ` · ${info.visitas.toLocaleString('pt-BR')} visitas` : ''}` : 'GymFit indisponível: perfil padrão da academia'}</span>
          </span>
          ${icon('chevron-down', 'gm__chev')}
        </button>
        ${btn}
      </div>
      <div class="gm__body" ${gymusicOpen ? '' : 'hidden'}>
        ${real ? '' : `<p class="gm__warn">${icon('alert', 'icon--sm')}<span>O GymFit não respondeu, então a playlist usa o perfil padrão da academia${info.motivo ? ` (${escapeHtml(info.motivo)})` : ''}.</span></p>`}
        <div class="stats">
          <div class="stat"><div class="stat__value">${Math.round(info.feminino_pct)}%</div><div class="stat__label">mulheres</div></div>
          <div class="stat"><div class="stat__value">${info.idade_mediana ?? '—'}</div><div class="stat__label">idade mediana</div></div>
          <div class="stat"><div class="stat__value">${info.total}<small> / ${info.alvo}</small></div><div class="stat__label">músicas${info.incompleta ? ' (completando)' : ''}</div><div class="meter"><span style="width:${completo}%"></span></div></div>
        </div>
        ${estilos.length ? `<div class="mix"><p class="mix__title">Mistura de estilos</p><div class="mix__bar">${bar}</div><ul class="mix__legend">${legend}</ul></div>` : ''}
        <p class="gm__foot">Atualizada em ${quando}. Todo dia à meia-noite ela se completa sozinha e toda segunda às 03:30 troca 30% das músicas.${renovada}${info.incompleta ? ' Ainda está completando: continua na próxima atualização.' : ''}</p>
      </div>
    </div>`;
}

function renderTrackRow(item, n) {
  const st = item.status;
  const paused = Boolean(snap && snap.paused);
  const playLabel = st === 'tocando' ? (paused ? 'Continuar' : 'Pausar') : st === 'tocada' ? 'Tocar de novo' : 'Tocar agora';
  const playIcon = st === 'tocando' && !paused ? 'pause' : 'play';
  const marker = n || (st === 'tocada' ? '✓' : '•');
  const m = item.matricula ? escapeHtml(item.matricula) : '';

  return `
    <div class="track ${st === 'tocando' ? 'is-playing' : ''} ${st === 'tocada' ? 'is-played' : ''}" data-status="${escapeHtml(st)}" data-id="${item.id}" data-track-id="${escapeHtml(item.track_id)}">
      <button class="track__play" data-row-play="${item.id}" title="${playLabel}" aria-label="${escapeHtml(`${playLabel}: ${item.nome}`)}">
        <span class="track__n">${marker}</span>
        ${EQ_HTML}
        <svg class="icon" aria-hidden="true"><use data-row-icon href="${ICONS}#${playIcon}"/></svg>
      </button>
      ${item.capa_url ? `<img class="track__cover" src="${escapeHtml(item.capa_url)}" alt="" loading="lazy" />` : '<div class="track__cover"></div>'}
      <div class="track__info">
        <div class="track__name" title="${escapeHtml(item.nome)}">${escapeHtml(item.nome)}</div>
        <div class="track__artist">
          <span>${escapeHtml(item.artista)}</span>
          ${m ? `<span class="tag tag--student" title="Sugerida pelo aluno de matrícula ${m}">${icon('user')}${m}</span>` : ''}
          <span class="tag tag--next">Próxima</span>
        </div>
      </div>
      <div class="track__dur">${fmtDuration(Number(item.duracao_ms))}</div>
      <div class="track__actions">
        ${st === 'tocando' ? `<button class="btn btn--ghost btn--icon btn--sm" data-skip title="Pular para a próxima">${icon('skip', 'icon--sm')}</button>` : ''}
        ${st === 'tocada' ? `<button class="btn btn--ghost btn--icon btn--sm" data-action="pendente" data-id="${item.id}" title="Voltar para a fila">${icon('undo', 'icon--sm')}</button>` : ''}
        <a class="btn btn--ghost btn--icon btn--sm" href="https://open.spotify.com/search/${encodeURIComponent(item.nome + ' ' + item.artista)}" target="_blank" rel="noopener" title="Abrir busca no Spotify (manual)">${icon('external', 'icon--sm')}</a>
        <button class="btn btn--ghost btn--icon btn--sm" data-action="removida" data-id="${item.id}" title="Excluir da lista (para sempre)">${icon('trash', 'icon--sm')}</button>
      </div>
      ${st === 'tocando' ? `<div class="track__progress"><div id="progress-${item.id}"></div></div>` : ''}
    </div>`;
}

function emptyState(iconName, title, text) {
  return `<div class="empty">${icon(iconName)}<strong>${title}</strong>${text}</div>`;
}

function moreButton(kind, remaining) {
  return `<div class="track-more"><button class="btn btn--ghost btn--sm" data-more="${kind}">Mostrar mais ${Math.min(ROW_PAGE, remaining)} <span class="tnum">(faltam ${remaining})</span></button></div>`;
}

function resetRowLimits() {
  pendLimit = ROW_PAGE;
  playedLimit = ROW_PAGE;
}

function showMore(kind) {
  if (kind === 'played') playedLimit += ROW_PAGE;
  else pendLimit += ROW_PAGE;
  renderTracks(true);
}

// O botão "Mostrar mais" da fila se aperta sozinho quando chega perto da tela (rolagem contínua)
function observeMore() {
  if (moreObserver) moreObserver.disconnect();
  const el = tracksEl.querySelector('[data-more="pend"]');
  if (!el || !('IntersectionObserver' in window)) return;
  moreObserver = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting)) {
      moreObserver.disconnect();
      showMore('pend');
    }
  }, { rootMargin: '600px 0px' });
  moreObserver.observe(el);
}

let tracksSig = '';
function renderTracks(force) {
  const ctx = viewingCtx();
  if (!ctx) { tracksEl.innerHTML = ''; tracksSig = ''; return; }
  const sig = JSON.stringify([ctx.id, ctx.aleatorio, lastQueue.items, trackFilter, playedOpen, pendLimit, playedLimit]);
  if (!force && sig === tracksSig) return;
  tracksSig = sig;

  const items = lastQueue.items;
  const kind = contextKind(ctx);
  if (!items.length) {
    tracksEl.innerHTML = kind === 'pedidos'
      ? emptyState('qr', 'Nenhum pedido na fila', 'Mostre o QR code aos alunos: as sugestões deles aparecem aqui.')
      : kind === 'sexta'
        ? emptyState('calendar', 'Nenhum pedido para este período', 'Os alunos pedem pelo card <strong>Minha Música</strong> do GymFit, e os pedidos tocam na sexta.')
      : emptyState('music', 'Lista vazia', 'Use <strong>Adicionar músicas</strong> para buscar no catálogo ou colar uma lista inteira.');
    return;
  }

  const f = normalize(trackFilter);
  const match = (i) => !f || normalize(`${i.nome} ${i.artista} ${i.matricula || ''}`).includes(f);
  const playing = items.filter((i) => i.status === 'tocando').filter(match);
  const pendAll = items.filter((i) => i.status === 'pendente');
  const pend = pendAll.map((it, idx) => [it, idx + 1]).filter(([it]) => match(it));
  const playedAll = items.filter((i) => i.status === 'tocada');
  const played = playedAll.filter(match);

  if (f && !playing.length && !pend.length && !played.length) {
    tracksEl.innerHTML = emptyState('search', 'Nada encontrado', `Nenhuma música desta lista combina com “${escapeHtml(trackFilter)}”.`);
    return;
  }

  const count = (shown, total) => (f && shown !== total ? `${shown} de ${total}` : `${total}`);
  let html = '';
  if (playing.length) {
    html += `<div class="track-section"><div class="track-section__head"><span>Tocando agora</span></div>${playing.map((i) => renderTrackRow(i)).join('')}</div>`;
  }
  if (pend.length || !f) {
    const rows = pend.length
      ? pend.slice(0, pendLimit).map(([i, n]) => renderTrackRow(i, ctx.aleatorio ? null : n)).join('')
        + (pend.length > pendLimit ? moreButton('pend', pend.length - pendLimit) : '')
      : `<div class="empty">${icon('check')}<strong>Fila vazia</strong>Todas as músicas desta lista já tocaram hoje. Elas voltam para a fila à meia-noite.</div>`;
    html += `<div class="track-section"><div class="track-section__head"><span>Na fila · <span class="tnum">${count(pend.length, pendAll.length)}</span>${ctx.aleatorio ? ' · ordem aleatória' : ''}</span></div>${rows}</div>`;
  }
  if (played.length) {
    const open = playedOpen || Boolean(f);
    html += `<div class="track-section">
      <div class="track-section__head">
        <button class="track-section__toggle" data-toggle-played aria-expanded="${open}">${icon('chevron-down', 'icon--sm')} Já tocadas hoje · <span class="tnum">${count(played.length, playedAll.length)}</span></button>
        <span>voltam à fila à meia-noite</span>
      </div>
      ${open ? played.slice(0, playedLimit).map((i) => renderTrackRow(i)).join('') + (played.length > playedLimit ? moreButton('played', played.length - playedLimit) : '') : ''}
    </div>`;
  }
  tracksEl.innerHTML = html;
  observeMore();
  renderRowStates();
  updateProgressUi();
}

function renderDetail(force) {
  renderDetailHead(force);
  renderGymusic(force);
  renderTracks(force);
}

let selectsSig = '';
let selectFollows = null;
function renderSelects(contexts) {
  const sig = JSON.stringify(contexts.map((c) => [c.id, c.nome]));
  if (sig !== selectsSig) {   // recriar as opções fecharia o menu aberto
    selectsSig = sig;
    const previous = addContextSelect.value;
    addContextSelect.innerHTML = KIND_GROUPS
      .map(([kind, title]) => {
        const opts = contexts.filter((c) => contextKind(c) === kind).map((c) => `<option value="${c.id}">${escapeHtml(c.nome)}</option>`).join('');
        return opts ? `<optgroup label="${title}">${opts}</optgroup>` : '';
      })
      .join('');
    if (contexts.some((c) => String(c.id) === previous)) addContextSelect.value = previous;
  }
  // "Adicionar em" acompanha a lista aberta (dá para escolher outra depois)
  if (lastQueue.viewingContextId && lastQueue.viewingContextId !== selectFollows) {
    selectFollows = lastQueue.viewingContextId;
    addContextSelect.value = String(selectFollows);
  }
}

function renderAll(force) {
  renderLibrary(force);
  renderDetail(force);
  renderSelects(lastQueue.contexts);
  renderPlayer();
}

// ------------------------------------------------------------------- filas

let queueInFlight = null;
let queueDirty = false;
let scrollDetailTop = false;
function loadQueue() {
  if (queueInFlight) { queueDirty = true; return queueInFlight; }
  queueInFlight = (async () => {
    do {
      queueDirty = false;
      const asked = viewingContextId;
      const qs = asked ? `?contextId=${asked}` : '';
      const r = await api('GET', `/api/queue${qs}`);
      if (!r.ok) break;
      if (asked !== viewingContextId) { queueDirty = true; continue; } // trocou de lista no meio da consulta
      lastQueue = r.data;
      // lista aberta foi excluída em outra tela: volta para a padrão
      if (viewingContextId && !lastQueue.contexts.some((c) => c.id === viewingContextId)) {
        viewingContextId = null;
        saveView(null);
        queueDirty = true;
        continue;
      }
      renderAll();
      detailEl.classList.remove('is-loading');
      if (scrollDetailTop) {
        scrollDetailTop = false;
        detailEl.scrollTop = 0;
        if (window.matchMedia('(max-width: 759px)').matches) window.scrollTo(0, 0);
      }
    } while (queueDirty);
  })().finally(() => { queueInFlight = null; });
  return queueInFlight;
}

async function refreshAll() {
  await pollPlayer(true);
  await loadQueue();
}

// Executa uma ação de controle e mostra o erro (mensagem do servidor) se falhar
async function control(method, url, body) {
  const r = await api(method, url, body);
  if (!r.ok) {
    toast(r.data.erro || 'Não foi possível executar o comando.', 'erro');
  } else {
    if (r.data.aviso) toast(r.data.aviso, 'erro');
    const puladas = (r.data.puladas || (r.data.avanco && r.data.avanco.puladas) || []);
    if (puladas.length) toast(`Não achei no Spotify e pulei: ${puladas.join(', ')}`, 'erro');
  }
  await refreshAll();
  return r;
}

function openList(id) {
  if (!id) return;
  const current = lastQueue ? lastQueue.viewingContextId : viewingContextId;
  if (id !== current) {
    trackFilter = '';
    trackFilterInput.value = '';
    playedOpen = false;
    gymusicOpen = false;
    resetRowLimits();
    scrollDetailTop = true;
    detailEl.classList.add('is-loading');
  }
  viewingContextId = id;
  saveView(id);
  workspaceEl.dataset.view = 'detail';
  libraryEl.querySelectorAll('.lib-item').forEach((b) => b.classList.toggle('is-selected', Number(b.dataset.open) === id));
  if (id === current && window.matchMedia('(max-width: 759px)').matches) window.scrollTo(0, 0);
  loadQueue();
}

const SEXTA_AVISO_EXCLUIR = 'Os pedidos dos alunos saem como <strong>removida pela equipe</strong> e a música não pode mais ser pedida para a Playlist de Sexta.';

// Exclui uma música (para sempre) e oferece "Desfazer" por alguns segundos.
// Na Playlist de Sexta não dá para desfazer (o pedido do aluno já sai como "removida pela
// equipe" no servidor), então pede confirmação antes.
async function excluirMusica(item) {
  const sexta = isSextaItem(item);
  if (sexta) {
    const ok = await confirmDialog({
      title: 'Excluir este pedido?',
      html: `<p><strong>${escapeHtml(item.nome)}</strong> sai da lista para sempre. ${SEXTA_AVISO_EXCLUIR}</p>`,
      confirmLabel: 'Excluir',
      danger: true,
    });
    if (!ok) return { ok: false, cancelado: true };
  }
  const r = await control('PATCH', `/api/queue/${item.id}`, { status: 'removida' });
  if (r.ok && sexta) toast(`“${item.nome}” foi excluída da lista.`);
  else if (r.ok) {
    toast(`“${item.nome}” foi excluída da lista.`, 'ok', {
      action: {
        label: 'Desfazer',
        fn: async () => {
          const u = await control('PATCH', `/api/queue/${item.id}`, { status: 'pendente' });
          if (u.ok) toast(`“${item.nome}” voltou para a fila.`);
        },
      },
    });
  }
  return r;
}

// ---------------------------------------------------------------- menu flutuante

let menuAnchor = null;
let menuItems = [];

function openMenu(anchor, items) {
  if (menuAnchor === anchor && !menuEl.hidden) { closeMenu(); return; }
  closeMenu();
  menuItems = items;
  menuEl.innerHTML = items
    .map((it, i) => {
      if (it === 'sep') return '<div class="menu__sep" role="separator"></div>';
      if (it.note) return `<div class="menu__note">${it.note}</div>`;
      if (it.href) {
        return `<a class="menu__item" role="menuitem" href="${it.href}" ${it.target ? `target="${it.target}" rel="noopener"` : ''}>${icon(it.icon)}${escapeHtml(it.label)}</a>`;
      }
      return `<button class="menu__item ${it.danger ? 'menu__item--danger' : ''}" role="menuitem" data-i="${i}" ${it.disabled ? 'disabled' : ''}>${icon(it.icon)}${escapeHtml(it.label)}</button>`;
    })
    .join('');
  menuEl.hidden = false;
  const r = anchor.getBoundingClientRect();
  const mw = menuEl.offsetWidth;
  const mh = menuEl.offsetHeight;
  let left = Math.min(r.right - mw, window.innerWidth - mw - 8);
  if (left < 8) left = 8;
  let top = r.bottom + 6;
  if (top + mh > window.innerHeight - 8) top = Math.max(8, r.top - mh - 6);
  menuEl.style.left = `${left}px`;
  menuEl.style.top = `${top}px`;
  menuAnchor = anchor;
  anchor.setAttribute('aria-expanded', 'true');
  const first = menuEl.querySelector('.menu__item:not(:disabled)');
  if (first) first.focus();
}

function closeMenu() {
  if (menuEl.hidden) return;
  menuEl.hidden = true;
  if (menuAnchor) menuAnchor.setAttribute('aria-expanded', 'false');
  menuAnchor = null;
}

menuEl.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-i]');
  if (!b) {
    if (e.target.closest('a')) closeMenu();
    return;
  }
  const it = menuItems[Number(b.dataset.i)];
  closeMenu();
  if (it && it.action) it.action();
});

menuEl.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  const items = [...menuEl.querySelectorAll('.menu__item:not(:disabled)')];
  const i = items.indexOf(document.activeElement);
  const next = e.key === 'ArrowDown' ? items[(i + 1) % items.length] : items[(i - 1 + items.length) % items.length];
  if (next) next.focus();
});

document.addEventListener('pointerdown', (e) => {
  if (!menuEl.hidden && !menuEl.contains(e.target) && !(menuAnchor && menuAnchor.contains(e.target))) closeMenu();
});
window.addEventListener('resize', closeMenu);
document.addEventListener('scroll', (e) => { if (!menuEl.contains(e.target)) closeMenu(); }, true);

// ---------------------------------------------------------------------- diálogo

let modalResolve = null;
let modalCollect = null;
let modalReturnFocus = null;

function openModal({ title, html, confirmLabel = 'Confirmar', danger = false, collect = null, focus = null }) {
  closeMenu();
  if (modalResolve) finishModal(null);
  $('modal-title').textContent = title;
  $('modal-body').innerHTML = html;
  const confirmBtn = $('modal-confirm');
  confirmBtn.textContent = confirmLabel;
  confirmBtn.className = `btn ${danger ? 'btn--danger-solid' : 'btn--primary'}`;
  modalCollect = collect;
  modalReturnFocus = document.activeElement;
  modalEl.hidden = false;
  const target = focus ? $('modal-body').querySelector(focus) : danger ? $('modal-cancel') : confirmBtn;
  if (target) target.focus();
  return new Promise((resolve) => { modalResolve = resolve; });
}

function finishModal(value) {
  const resolve = modalResolve;
  modalResolve = null;
  modalEl.hidden = true;
  $('modal-body').innerHTML = '';
  if (modalReturnFocus && modalReturnFocus.isConnected && modalReturnFocus.focus) modalReturnFocus.focus();
  if (resolve) resolve(value);
}

function confirmModal() {
  const value = modalCollect ? modalCollect() : true;
  if (value === undefined) return; // formulário inválido: continua aberto
  finishModal(value);
}

$('modal-confirm').addEventListener('click', confirmModal);
modalEl.addEventListener('click', (e) => {
  if (e.target.closest('[data-modal-cancel]')) finishModal(modalCollect ? null : false);
  const sw = e.target.closest('[data-cor]');
  if (sw) {
    $('modal-body').querySelectorAll('[data-cor]').forEach((b) => b.setAttribute('aria-checked', String(b === sw)));
  }
});
modalEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.matches('input')) { e.preventDefault(); confirmModal(); }
});

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!modalEl.hidden) finishModal(modalCollect ? null : false);
  else if (!menuEl.hidden) {
    const anchor = menuAnchor;
    closeMenu();
    if (anchor) anchor.focus();
  }
});

function confirmDialog(opts) {
  return openModal({ ...opts, collect: null }).then(Boolean);
}

// Nome e cor de uma lista (nova ou existente)
function listFormDialog({ title, nome = '', cor = null, confirmLabel, nomeFixo = false }) {
  const atual = cor || CORES_LISTA[Math.floor(Math.random() * CORES_LISTA.length)];
  const cores = CORES_LISTA.some((c) => c.toLowerCase() === atual.toLowerCase()) ? CORES_LISTA : [atual, ...CORES_LISTA];
  const html = `
    <label class="field">
      <span class="field__label">Nome da lista</span>
      <input class="input" id="lf-nome" maxlength="60" value="${escapeHtml(nome)}" placeholder="Ex.: Treino funcional" ${nomeFixo ? 'readonly' : ''} />
    </label>
    ${nomeFixo ? '<p class="hint">Esta lista recebe os pedidos do QR code, por isso o nome não muda.</p>' : ''}
    <div class="field">
      <span class="field__label">Cor</span>
      <div class="swatches" role="radiogroup" aria-label="Cor da lista">
        ${cores.map((c) => `<button type="button" class="swatch" role="radio" data-cor="${escapeHtml(c)}" style="--c:${escapeHtml(c)}" aria-checked="${c.toLowerCase() === atual.toLowerCase()}" aria-label="Cor ${escapeHtml(c)}"></button>`).join('')}
      </div>
    </div>`;
  return openModal({
    title,
    html,
    confirmLabel,
    focus: nomeFixo ? null : '#lf-nome',
    collect: () => {
      const input = $('lf-nome');
      const n = input.value.trim();
      if (!n) { input.focus(); return undefined; }
      const sel = $('modal-body').querySelector('[data-cor][aria-checked="true"]');
      return { nome: n, cor: sel ? sel.dataset.cor : atual };
    },
  });
}

// ------------------------------------------------------------- ações das listas

async function playList(ctx) {
  const pend = lastQueue.items.filter((i) => i.status === 'pendente');
  if (!pend.length) { toast('Não há músicas na fila desta lista.', 'erro'); return; }
  const pick = ctx.aleatorio ? pend[Math.floor(Math.random() * pend.length)] : pend[0];
  await control('POST', '/api/player/play', { itemId: pick.id });
}

async function clearList(ctx) {
  const tocandoAqui = snap && snap.nowPlaying && snap.nowPlaying.contextId === ctx.id;
  const ok = await confirmDialog({
    title: 'Excluir todas as músicas?',
    html: `<p>Todas as músicas de <strong>${escapeHtml(ctx.nome)}</strong> saem da lista <strong>para sempre</strong>: não voltam no outro dia, e isso não pode ser desfeito.</p>${ctx.sexta_periodo ? `<p>${SEXTA_AVISO_EXCLUIR}</p>` : ''}${tocandoAqui ? '<p>A música que está tocando agora é desta lista e vai parar.</p>' : ''}`,
    confirmLabel: 'Excluir todas',
    danger: true,
  });
  if (!ok) return;

  clearingContexts.add(ctx.id);
  const r = await api('DELETE', `/api/queue/context/${ctx.id}`);
  clearingContexts.delete(ctx.id);
  if (r.ok) {
    const n = r.data.excluidas || 0;
    toast(n ? `${n} ${n === 1 ? 'música excluída' : 'músicas excluídas'} de “${ctx.nome}”.` : `“${ctx.nome}” já estava vazia.`);
  } else {
    toast(r.data.erro || 'Não foi possível excluir as músicas.', 'erro');
  }
  await refreshAll();
}

async function deleteList(ctx) {
  const ok = await confirmDialog({
    title: 'Excluir esta lista?',
    html: `<p>A lista <strong>${escapeHtml(ctx.nome)}</strong> e as ${ctx.naFila} músicas na fila dela são apagadas. Isso não pode ser desfeito.</p>`,
    confirmLabel: 'Excluir lista',
    danger: true,
  });
  if (!ok) return;
  const r = await api('DELETE', `/api/contexts/${ctx.id}`);
  if (r.ok) {
    if (viewingContextId === ctx.id || (lastQueue && lastQueue.viewingContextId === ctx.id)) {
      viewingContextId = null;
      saveView(null);
    }
    toast(`Lista “${ctx.nome}” excluída.`);
    await refreshAll();
  } else {
    toast(r.data.erro || 'Falha ao excluir a lista.', 'erro');
  }
}

async function editList(ctx) {
  const kind = contextKind(ctx);
  const v = await listFormDialog({
    title: kind === 'pedidos' ? 'Cor da lista' : 'Editar lista',
    nome: ctx.nome,
    cor: ctx.cor,
    confirmLabel: 'Salvar',
    nomeFixo: kind === 'pedidos',
  });
  if (!v) return;
  const payload = { cor: v.cor };
  if (v.nome !== ctx.nome) payload.nome = v.nome;
  const r = await api('PATCH', `/api/contexts/${ctx.id}`, payload);
  if (!r.ok) toast(r.data.erro || 'Não foi possível salvar a lista.', 'erro');
  await loadQueue();
}

async function moveList(id, dir) {
  const contexts = lastQueue.contexts;
  const byKind = (k) => contexts.filter((c) => contextKind(c) === k).map((c) => c.id);
  const mine = byKind('lista');
  const i = mine.indexOf(id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= mine.length) return;
  [mine[i], mine[j]] = [mine[j], mine[i]];
  const order = KIND_GROUPS.flatMap(([k]) => (k === 'lista' ? mine : byKind(k)));
  const r = await api('POST', '/api/contexts/reorder', { order });
  if (!r.ok) toast('Não foi possível mudar a ordem.', 'erro');
  await loadQueue();
}

function openListMenu(anchor, ctx) {
  const kind = contextKind(ctx);
  const mine = lastQueue.contexts.filter((c) => contextKind(c) === 'lista');
  const idx = mine.findIndex((c) => c.id === ctx.id);
  const items = [
    { label: kind === 'pedidos' ? 'Mudar a cor' : 'Renomear ou mudar a cor', icon: 'pencil', action: () => editList(ctx) },
  ];
  if (kind === 'lista') {
    items.push(
      { label: 'Mover para cima', icon: 'arrow-up', disabled: idx <= 0, action: () => moveList(ctx.id, -1) },
      { label: 'Mover para baixo', icon: 'arrow-down', disabled: idx === mine.length - 1, action: () => moveList(ctx.id, 1) },
    );
  }
  items.push('sep', {
    label: clearingContexts.has(ctx.id) ? 'Excluindo…' : 'Excluir todas as músicas',
    icon: 'trash',
    danger: true,
    disabled: clearingContexts.has(ctx.id) || !lastQueue.items.length,
    action: () => clearList(ctx),
  });
  if (kind === 'lista') items.push({ label: 'Excluir lista', icon: 'x', danger: true, action: () => deleteList(ctx) });
  else if (kind === 'gymusic') items.push({ note: 'Playlist mantida pelo sistema: pode ser renomeada, mas não excluída.' });
  else if (kind === 'sexta') items.push({ note: 'Recebe os pedidos dos alunos pelo GymFit (card Minha Música): pode ser renomeada, mas não excluída.' });
  else items.push({ note: 'Lista fixa: recebe os pedidos do QR code.' });
  openMenu(anchor, items);
}

// -------------------------------------------------------------- eventos: biblioteca

libraryEl.addEventListener('click', (e) => {
  const b = e.target.closest('[data-open]');
  if (b) openList(Number(b.dataset.open));
});

libFilterInput.addEventListener('input', () => {
  libFilter = libFilterInput.value;
  renderLibrary(true);
});

$('detail-back').addEventListener('click', () => {
  workspaceEl.dataset.view = 'list';
  window.scrollTo(0, 0);
});

$('add-context-btn').addEventListener('click', async () => {
  const v = await listFormDialog({ title: 'Nova lista', confirmLabel: 'Criar lista' });
  if (!v) return;
  const r = await api('POST', '/api/contexts', v);
  if (r.ok) {
    toast(`Lista “${v.nome}” criada.`);
    openList(r.data.id);
  } else {
    toast(r.data.erro || 'Falha ao criar a lista.', 'erro');
  }
});

// -------------------------------------------------------------- eventos: lista aberta

detailHead.addEventListener('click', async (e) => {
  const ctx = viewingCtx();
  if (!ctx) return;

  const playBtn = e.target.closest('[data-play-list]');
  if (playBtn) {
    playBtn.disabled = true;
    try { await playList(ctx); } finally { playBtn.disabled = false; }
    return;
  }

  const toggleBtn = e.target.closest('[data-list-toggle]');
  if (toggleBtn) {
    toggleBtn.disabled = true;
    await control('POST', snap && snap.paused ? '/api/player/resume' : '/api/player/pause');
    return;
  }

  const randomBtn = e.target.closest('[data-random-context]');
  if (randomBtn) {
    const checked = randomBtn.getAttribute('aria-pressed') !== 'true';
    randomBtn.setAttribute('aria-pressed', String(checked));
    randomBtn.disabled = true;
    const r = await api('PATCH', `/api/contexts/${ctx.id}`, { aleatorio: checked });
    randomBtn.disabled = false;
    if (!r.ok) {
      randomBtn.setAttribute('aria-pressed', String(!checked));
      toast(r.data.erro || 'Não foi possível mudar o modo aleatório.', 'erro');
    } else {
      toast(checked ? `“${ctx.nome}” agora toca em ordem aleatória.` : `“${ctx.nome}” agora toca na ordem da fila.`);
    }
    await refreshAll();
    return;
  }

  const menuBtn = e.target.closest('[data-list-menu]');
  if (menuBtn) openListMenu(menuBtn, ctx);
});

detailGymusic.addEventListener('click', async (e) => {
  if (e.target.closest('[data-gm-toggle]')) {
    gymusicOpen = !gymusicOpen;
    renderGymusic(true);
    return;
  }

  const gymusicBtn = e.target.closest('[data-gymusic-update]');
  if (!gymusicBtn || gymusicBtn.disabled) return;
  const contextId = Number(gymusicBtn.dataset.ctx);
  const periodo = gymusicBtn.dataset.gymusicUpdate;
  curatingContexts.add(contextId);
  renderGymusic(true);
  const r = await api('POST', '/api/gymusic/atualizar', { periodo });
  curatingContexts.delete(contextId);
  if (r.ok) {
    const p = r.data.playlists && r.data.playlists[periodo];
    const n = p && p.adicionadas ? p.adicionadas : 0;
    toast(n ? `${n} ${n === 1 ? 'música nova entrou' : 'músicas novas entraram'} pelo perfil do período.` : 'A playlist já estava completa para o perfil atual.');
    if (r.data.fonte !== 'gymfit') toast('GymFit indisponível: usei o perfil padrão da academia.', 'erro');
  } else {
    toast(r.data.erro || 'Não foi possível atualizar a playlist.', 'erro');
  }
  await refreshAll();
  renderGymusic(true);
});

let trackFilterTimer = null;
trackFilterInput.addEventListener('input', () => {
  clearTimeout(trackFilterTimer);
  trackFilterTimer = setTimeout(() => {
    trackFilter = trackFilterInput.value;
    resetRowLimits();
    renderTracks(true);
  }, 120);
});

tracksEl.addEventListener('click', async (e) => {
  const moreBtn = e.target.closest('[data-more]');
  if (moreBtn) {
    showMore(moreBtn.dataset.more);
    return;
  }

  if (e.target.closest('[data-toggle-played]')) {
    playedOpen = !playedOpen;
    renderTracks(true);
    return;
  }

  const rowPlay = e.target.closest('[data-row-play]');
  if (rowPlay) {
    if (rowPlay.disabled) return;
    const row = rowPlay.closest('.track');
    rowPlay.disabled = true;
    try {
      if (row.dataset.status === 'tocando') {
        await control('POST', snap && snap.paused ? '/api/player/resume' : '/api/player/pause');
      } else {
        await control('POST', '/api/player/play', { itemId: Number(rowPlay.dataset.rowPlay) });
      }
    } finally {
      rowPlay.disabled = false;
    }
    return;
  }

  const skipBtn = e.target.closest('[data-skip]');
  if (skipBtn) {
    skipBtn.disabled = true;
    await control('POST', '/api/player/next');
    return;
  }

  const actionBtn = e.target.closest('[data-action]');
  if (actionBtn) {
    if (actionBtn.disabled) return;
    actionBtn.disabled = true;
    const id = Number(actionBtn.dataset.id);
    const item = lastQueue.items.find((i) => i.id === id) || { id, nome: 'A música' };
    if (actionBtn.dataset.action === 'removida') {
      const r = await excluirMusica(item);
      if (!r || !r.ok) actionBtn.disabled = false; // cancelou ou falhou: o botão volta a valer
    } else {
      const r = await control('PATCH', `/api/queue/${id}`, { status: actionBtn.dataset.action });
      if (r.ok && actionBtn.dataset.action === 'pendente') toast(`“${item.nome}” voltou para a fila.`);
    }
  }
});

// -------------------------------------------------- eventos: player (todas as telas)

nowPlayingEl.addEventListener('click', async (e) => {
  const source = e.target.closest('#now-playing-source');
  if (source) {
    openList(Number(source.dataset.contextId));
    return;
  }

  const btn = e.target.closest('[data-np-action]');
  if (!btn || btn.disabled || !snap || !snap.nowPlaying) return;
  const action = btn.dataset.npAction;
  btn.disabled = true;
  try {
    if (action === 'toggle') {
      await control('POST', snap.paused ? '/api/player/resume' : '/api/player/pause');
    } else if (action === 'skip') {
      await control('POST', '/api/player/next');
    } else if (action === 'delete') {
      await excluirMusica(snap.nowPlaying);
    } else if (action === 'delete-next' && snap.next) {
      await excluirMusica(snap.next);
    }
  } finally {
    btn.disabled = !snap || !snap.nowPlaying;
  }
});

// Volume: vale para o Player Oficial, de qualquer tela
let volumeDragging = false;
let volumeHoldUntil = 0;
let volumeTimer = null;
let volumeBeforeMute = 80;

function volumeIconName(pct) {
  if (pct === 0) return 'volume-off';
  if (pct < 50) return 'volume-low';
  return 'volume';
}

function setVolumeUi(pct) {
  volumeSlider.value = String(pct);
  volumeSlider.style.setProperty('--vol', `${pct}%`);
  volumeValueEl.textContent = `${pct}%`;
  volumeIconEl.setAttribute('href', `${ICONS}#${volumeIconName(pct)}`);
  volumeMuteBtn.title = pct === 0 ? 'Voltar o som' : 'Silenciar';
}

function renderVolume() {
  if (!snap || volumeDragging || performance.now() < volumeHoldUntil) return;
  setVolumeUi(snap.volume);
}

function requestVolume(pct) {
  volumeDragging = true;
  setVolumeUi(pct);
  if (spotifyPlayer) spotifyPlayer.setVolume(pct / 100); // feedback imediato na tela oficial

  clearTimeout(volumeTimer);
  volumeTimer = setTimeout(async () => {
    const r = await api('PUT', '/api/player/volume', { volumePercent: pct });
    volumeDragging = false;
    volumeHoldUntil = performance.now() + 2500; // dá tempo do servidor devolver o novo valor
    if (!r.ok) toast(r.data.erro || 'Não foi possível mudar o volume.', 'erro');
  }, 250);
}

volumeSlider.addEventListener('input', () => requestVolume(Number(volumeSlider.value)));

volumeMuteBtn.addEventListener('click', () => {
  const pct = Number(volumeSlider.value);
  if (pct > 0) {
    volumeBeforeMute = pct;
    requestVolume(0);
  } else {
    requestVolume(volumeBeforeMute || 50);
  }
});

// Na tela oficial, garante que o SDK está no volume combinado (caso o comando do Spotify não tenha chegado)
async function syncOfficialVolume() {
  if (!spotifyPlayer || !snap || volumeDragging || performance.now() < volumeHoldUntil) return;
  try {
    const current = await spotifyPlayer.getVolume();
    if (typeof current === 'number' && Math.abs(current * 100 - snap.volume) > 2) {
      spotifyPlayer.setVolume(snap.volume / 100);
    }
  } catch { /* SDK ainda carregando */ }
}

// ------------------------------------------------------- configurações (conta)

settingsBtn.addEventListener('click', () => {
  const items = [
    { note: `Conta do Spotify: <strong>${!spotifyChecked ? 'verificando…' : spotifyConnected ? 'conectada' : 'não conectada'}</strong>` },
  ];
  if (spotifyChecked && !spotifyConnected) {
    items.push({ label: 'Conectar Spotify', icon: 'link', href: '/api/spotify/login' });
  }
  if (spotifyConnected) {
    items.push({
      label: 'Desconectar Spotify',
      icon: 'logout',
      danger: true,
      action: async () => {
        const ok = await confirmDialog({
          title: 'Desconectar o Spotify?',
          html: '<p>O som para em todas as telas até alguém conectar a conta da academia de novo.</p>',
          confirmLabel: 'Desconectar',
          danger: true,
        });
        if (ok) location.href = '/api/spotify/logout';
      },
    });
  }
  items.push('sep', { label: 'Abrir página do aluno', icon: 'external', href: '/sugerir', target: '_blank' });
  openMenu(settingsBtn, items);
});

// ------------------------------------------------------- Player Oficial: ligar/desligar

async function toggleOfficial() {
  officialBtn.disabled = true;
  const turningOn = !isOfficial;
  const r = await api(turningOn ? 'PUT' : 'DELETE', '/api/player/official', { clientId });
  officialBtn.disabled = false;
  if (!r.ok) {
    toast(r.data.erro || 'Não foi possível alterar o Player Oficial.', 'erro');
    return;
  }
  if (channel) channel.postMessage({ t: 'changed' }); // avisa as outras abas deste navegador na hora
  await pollPlayer(true);                              // aplica o novo dono (liga/desliga o player local)
  if (turningOn) activatePlayerElement();
}

officialBtn.addEventListener('click', toggleOfficial);

function activatePlayerElement() {
  try {
    if (spotifyPlayer && typeof spotifyPlayer.activateElement === 'function') spotifyPlayer.activateElement();
  } catch { /* navegador sem suporte */ }
}
// Alguns navegadores só liberam o áudio depois de um clique na própria página
document.addEventListener('pointerdown', () => {
  activatePlayerElement();
  if (precisaClique) {
    precisaClique = false;
    queda.proximaEm = 0; // tenta já
    renderStatus();
  }
}, { passive: true });

function applyOfficialRole() {
  if (isOfficial) {
    playerError = null;
    playerErrorReconnect = false;
    maybeStartPlayer();
  } else {
    stopLocalPlayer();
    zerarQueda();
    tocouNestaPagina = false;
  }
  manterTelaAcordada();
  renderStatus();
}

function stopLocalPlayer() {
  if (spotifyPlayer) {
    try { spotifyPlayer.disconnect(); } catch { /* já desconectado */ }
  }
  spotifyPlayer = null;
  sdkDeviceId = null;
  semDeviceDesde = null;
  lastSdk = null;
  playerError = null;
  playerErrorReconnect = false;
}

// ------------------------------------------------------- Player Oficial: SDK do Spotify

window.__onSdkReady = () => {
  sdkReady = true;
  maybeStartPlayer();
};

let lastSdk = null;    // último estado lido do SDK (normalizado)
let lastReportAt = 0;
let advancingFor = null;
let earlyDisabledFor = null;
let advanceAvisado = null; // já mostrou o erro de avanço desta música

// Última vez que o som saiu de verdade: { itemId, uri, pos, dur, em }. É por ela que se sabe se a
// música ACABOU ou se CAIU: o SDK mostra o mesmo "pausada em 0:00" nos dois casos.
let bom = null;
let ultimaPos = null;        // { uri, pos, em }: para perceber "tocando" com a posição travada
let tocouNestaPagina = false;
let precisaClique = false;   // o navegador bloqueou o áudio até alguém clicar
let faixasPerdidas = 0;      // músicas seguidas que não tocaram de jeito nenhum
let religando = false;
let semDeviceDesde = null;
let errosAuth = 0;
let ultimaReconstrucao = -Infinity;
const uriAceita = {};        // item -> URI equivalente que o Spotify escolheu tocar no lugar

let queda = { desde: null, pos: 0, tentativas: 0, proximaEm: 0, voltouEm: null };
function zerarQueda() {
  queda = { desde: null, pos: 0, tentativas: 0, proximaEm: 0, voltouEm: null };
}
let ultimoErroSdk = null;    // último playback_error, para o log

function deveTocar() {
  return Boolean(snap && snap.nowPlaying && snap.deveTocar);
}

function normalizeSdkState(state) {
  if (!state || !state.track_window || !state.track_window.current_track) return null;
  const cur = state.track_window.current_track;
  return {
    position: state.position,
    duration: state.duration,
    paused: state.paused,
    loading: Boolean(state.loading),
    uri: cur.uri,
    linked: cur.linked_from ? cur.linked_from.uri : null,
  };
}

// O estado do SDK é da música que ele está tocando; só vale se for a que o servidor diz estar no ar
function sdkMatchesNowPlaying(s) {
  const np = snap && snap.nowPlaying;
  if (!s || !np) return false;
  if (uriAceita[np.id] === s.uri) return true;
  return Boolean(np.spotifyUri) && (s.uri === np.spotifyUri || s.linked === np.spotifyUri);
}

function maybeStartPlayer() {
  if (!sdkReady || !spotifyConnected || !isOfficial || spotifyPlayer || !window.Spotify) return;

  const player = new Spotify.Player({
    name: 'Som da Academia',
    getOAuthToken: async (callback) => {
      // Entregar um token vazio derruba o player; numa falha passageira, insiste
      for (let i = 0; i < 8; i++) {
        const r = await api('GET', '/api/spotify/token');
        if (r.data.accessToken) { callback(r.data.accessToken); return; }
        if (r.status === 409) break; // conta desconectada
        await sleep(2000);
      }
      callback('');
    },
    volume: (snap ? snap.volume : 80) / 100,
  });
  spotifyPlayer = player;
  const mine = () => spotifyPlayer === player; // ignora eventos de um player já desligado

  player.addListener('ready', ({ device_id }) => {
    if (!mine()) return;
    sdkDeviceId = device_id;
    semDeviceDesde = null;
    playerError = null;
    playerErrorReconnect = false;
    registerDevice(device_id);
    renderStatus();
  });
  player.addListener('not_ready', () => {
    if (!mine()) return;
    sdkDeviceId = null;
    renderStatus();
  });
  player.addListener('authentication_error', () => {
    if (!mine()) return;
    errosAuth += 1;
    sdkDeviceId = null; // o vigia cria outro player com um token novo
    if (errosAuth >= 3) {
      playerError = '<strong>Erro de autenticação com o Spotify.</strong> Reconecte a conta da academia.';
      playerErrorReconnect = true;
    }
    renderStatus();
  });
  player.addListener('autoplay_failed', () => {
    if (!mine()) return;
    precisaClique = true;
    renderStatus();
  });
  player.addListener('playback_error', ({ message }) => {
    if (!mine()) return;
    ultimoErroSdk = String(message || '').slice(0, 120); // o vigia religa e manda isto para o log
    console.warn('[player] o Spotify não conseguiu tocar a faixa:', message);
  });
  player.addListener('account_error', () => {
    if (!mine()) return;
    playerError = '<strong>Essa conta do Spotify não é Premium</strong> — o player de verdade exige Premium na conta conectada.';
    renderStatus();
  });
  player.addListener('initialization_error', ({ message }) => {
    if (!mine()) return;
    playerError = 'Não foi possível iniciar o player neste navegador: ' + escapeHtml(message);
    renderStatus();
  });
  player.addListener('player_state_changed', (state) => {
    if (!mine()) return;
    onSdkState(normalizeSdkState(state));
  });

  player.connect(); // se não conectar, o vigia cria outro player
  activatePlayerElement();
}

// Joga fora o player e cria outro. Ao ficar pronto, registerDevice continua a música de onde parou.
function reconstruirPlayer() {
  ultimaReconstrucao = performance.now();
  const erro = playerError;
  const reconectar = playerErrorReconnect;
  stopLocalPlayer();
  playerError = erro; // segue visível até o novo ficar pronto
  playerErrorReconnect = reconectar;
  maybeStartPlayer();
}

// Avisa o servidor qual é o device desta tela; se a música estava tocando, ele a retoma aqui
async function registerDevice(deviceId, tentativa = 0) {
  const r = await api('PUT', '/api/player/device', { clientId, deviceId, continuar: tocouNestaPagina });
  if (r.status === 403) return; // perdeu o posto de oficial
  if (!r.ok) {
    if (tentativa < 5 && sdkDeviceId === deviceId) {
      await sleep(2000);
      if (sdkDeviceId === deviceId) registerDevice(deviceId, tentativa + 1);
    } else {
      toast('Não consegui registrar o Player Oficial no servidor.', 'erro');
    }
    return;
  }
  await refreshAll();
}

function onSdkState(s) {
  lastSdk = s;
  if (!s) return;
  vigiarSom(s);
  if (sdkMatchesNowPlaying(s)) {
    espelharSdk(s);
    renderPlayer();
    renderRowStates();
  }
  reportToServer(); // pausou, continuou ou trocou de faixa: as outras telas precisam saber já
}

// Reflete o SDK nesta tela na hora. "Pausada" (botão) é só o que a equipe mandou; o resto é queda.
function espelharSdk(s) {
  snap.semSom = deveTocar() && s.paused;
  if (!snap.semSom) snap.positionMs = s.position;
  snap.durationMs = s.duration;
  snap.at = performance.now();
}

/**
 * Compara o que devia estar tocando com o que o SDK mostra. Roda a cada segundo e a cada evento.
 *  - tocando: guarda a posição boa;
 *  - parou perto do fim: a música acabou, avança;
 *  - parou antes disso: caiu, religa a MESMA música de onde parou.
 */
function vigiarSom(s) {
  if (!isOfficial || !snap || !snap.nowPlaying) return;
  const agora = performance.now();
  const np = snap.nowPlaying;

  // Tocando uma versão equivalente (o Spotify troca a faixa por outra licença): aceita como a mesma.
  // A faixa da música anterior não conta: essa é uma troca que não aconteceu.
  const daAnterior = bom && bom.itemId !== np.id && s && bom.uri === s.uri;
  if (s && !s.paused && !sdkMatchesNowPlaying(s) && !daAnterior && queda.desde !== null
      && agora - queda.desde >= CFG.QUEDA_TOLERANCIA_MS) {
    uriAceita[np.id] = s.uri;
  }

  const certa = sdkMatchesNowPlaying(s);
  if (certa && !s.paused) {
    if (!ultimaPos || ultimaPos.uri !== s.uri || ultimaPos.pos !== s.position) {
      const andou = Boolean(ultimaPos && ultimaPos.uri === s.uri && s.position > ultimaPos.pos);
      ultimaPos = { uri: s.uri, pos: s.position, em: agora };
      if (andou) {
        bom = { itemId: np.id, uri: s.uri, pos: s.position, dur: s.duration, em: agora };
        const voltou = queda.tentativas > 0 || precisaClique;
        // Voltou: mas se cair de novo em segundos é a MESMA queda, e as tentativas têm de ir se
        // espaçando. Zerar já aqui fazia o painel recarregar a música a cada 10 s, em loop.
        queda.desde = null;
        if (queda.voltouEm === null) queda.voltouEm = agora;
        if (agora - queda.voltouEm >= CFG.SOM_FIRME_MS) zerarQueda();
        tocouNestaPagina = true;
        precisaClique = false;
        faixasPerdidas = 0;
        errosAuth = 0;
        if (voltou) renderStatus();
      }
    }
    if (agora - ultimaPos.em < CFG.TRAVADA_MS) return;
  }

  if (!deveTocar()) { queda.desde = null; return; }
  if (advancingFor === np.id) return; // já está passando para a próxima

  if (queda.desde === null) {
    queda.desde = agora;
    queda.voltouEm = null;
    // onde o som parou: última posição boa + o tempo desde então (a leitura é a cada segundo;
    // numa aba em segundo plano pode demorar até 1 min)
    const mesma = bom && bom.itemId === np.id;
    const parado = certa && s.paused && s.position > 0 ? s.position : null;
    const estimada = mesma ? Math.min(bom.dur, bom.pos + (certa && !s.paused ? 0 : Math.min(agora - bom.em, 65000))) : snapPositionMs();
    queda.pos = parado !== null ? parado : estimada;
  }

  if (bom && bom.itemId === np.id && bom.dur - queda.pos <= CFG.FIM_MARGEM_MS) {
    requestAdvance(np.id);
    return;
  }
  const tolerancia = certa && s.loading ? CFG.CARREGANDO_MS : CFG.QUEDA_TOLERANCIA_MS;
  if (agora - queda.desde >= tolerancia && agora >= queda.proximaEm && !precisaClique) religar();
}

/** Tentativas de trazer o som de volta, da mais leve para a mais pesada. */
async function religar() {
  // Player ainda conectando: não conta tentativa nem desiste da música; vigiarDevice cuida dele
  if (religando || !sdkDeviceId) return;
  religando = true;
  try {
    const item = snap.nowPlaying;
    await pollPlayer(true); // alguém pode ter pausado ou trocado de música agora mesmo
    if (!isOfficial || !deveTocar() || snap.nowPlaying.id !== item.id || queda.desde === null) return;

    const n = ++queda.tentativas;
    const esperas = CFG.RELIGAR_ESPERAS_MS;
    queda.proximaEm = performance.now() + esperas[Math.min(n, esperas.length) - 1];
    renderStatus();

    const s = lastSdk;
    const tocouAlgo = Boolean(bom && bom.itemId === item.id);
    if (n === 5 && !tocouAlgo && faixasPerdidas < 2) { // esta faixa nunca tocou: passa para a próxima
      await desistirDaFaixa(item.id);
      return;
    }
    // 1ª de cada 3: só manda continuar, sem recarregar (aproveita o que já baixou)
    const soContinuar = n % 3 === 1 && s && s.paused && s.position > 0 && sdkMatchesNowPlaying(s);
    const reconstruir = !soContinuar && n % 3 === 0; // a sessão do player pode ter morrido
    const acao = soContinuar ? 'continuar' : reconstruir ? 'reconstruir' : 'recarregar';
    const corpo = { clientId, itemId: item.id, positionMs: Math.max(0, Math.round(queda.pos)), acao, diag: diagnostico(s, n) };
    if (soContinuar) {
      api('POST', '/api/player/recover', corpo); // só para o log
      await Promise.race([Promise.resolve(spotifyPlayer.resume()).catch(() => {}), sleep(3000)]);
      return;
    }
    if (reconstruir) {
      api('POST', '/api/player/recover', corpo); // só para o log
      reconstruirPlayer();
      return;
    }
    const r = await api('POST', '/api/player/recover', corpo);
    if (!r.ok && r.data.codigo === 'sem_uri') await desistirDaFaixa(item.id);
  } finally {
    religando = false;
  }
}

// Retrato da queda para o log do servidor (nada que identifique pessoas)
function diagnostico(s, tentativa) {
  const c = navigator.connection || {};
  const ua = navigator.userAgent;
  return {
    tentativa,
    sdk: s ? { pausado: s.paused, carregando: s.loading, pos: s.position, certa: sdkMatchesNowPlaying(s) } : null,
    paradoHaMs: Math.round(performance.now() - queda.desde),
    device: Boolean(sdkDeviceId),
    erro: ultimoErroSdk,
    online: navigator.onLine,
    rede: [c.effectiveType, c.downlink, c.rtt].filter((v) => v !== undefined).join('/'),
    aba: document.visibilityState,
    navegador: /Edg\//.test(ua) ? 'edge' : /Firefox\//.test(ua) ? 'firefox' : /OPR\//.test(ua) ? 'opera' : /Chrome\//.test(ua) ? 'chrome' : 'outro',
  };
}

async function desistirDaFaixa(itemId) {
  const r = await api('POST', '/api/player/ended', { clientId, itemId, falhou: true });
  if (r.ok && !r.data.ignorado) {
    faixasPerdidas += 1; // depois de 2 seguidas para de pular: o problema não é a música
    await refreshAll();
  }
}

// O player desta tela está sem conexão com o Spotify (not_ready, token recusado, nunca ficou pronto)
function vigiarDevice() {
  if (sdkDeviceId) { semDeviceDesde = null; return; }
  const agora = performance.now();
  if (semDeviceDesde === null) semDeviceDesde = agora;
  const intervalo = errosAuth >= 3 ? 60000 : CFG.SEM_DEVICE_MS;
  if (agora - semDeviceDesde >= CFG.SEM_DEVICE_MS && agora - ultimaReconstrucao >= intervalo) reconstruirPlayer();
}

// Mandaram pausar e o player continua tocando (o comando do Spotify não chegou)
let tocandoSemDeverDesde = null;
async function vigiarPausa(s) {
  const errado = snap && snap.nowPlaying && !snap.deveTocar && s && !s.paused && sdkMatchesNowPlaying(s);
  if (!errado) { tocandoSemDeverDesde = null; return; }
  const agora = performance.now();
  if (tocandoSemDeverDesde === null) tocandoSemDeverDesde = agora;
  if (agora - tocandoSemDeverDesde < CFG.QUEDA_TOLERANCIA_MS) return;
  tocandoSemDeverDesde = null;
  const fresco = await pollPlayer(true);
  if (fresco && isOfficial && spotifyPlayer && !deveTocar()) spotifyPlayer.pause();
}

// Impede o computador do som de apagar a tela e dormir (o que corta a música)
let wakeLock = null;
async function manterTelaAcordada() {
  try {
    if (isOfficial && !wakeLock && navigator.wakeLock && document.visibilityState === 'visible') {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!isOfficial && wakeLock) {
      await wakeLock.release();
    }
  } catch { /* navegador sem suporte ou economia de bateria */ }
}
document.addEventListener('visibilitychange', manterTelaAcordada);
window.addEventListener('online', () => { queda.proximaEm = 0; }); // a internet voltou: tenta já

// early = true: faltam poucos segundos (avanço antecipado). Se não houver próxima, a música toca até o fim.
async function requestAdvance(itemId, early = false) {
  if (advancingFor === itemId) return;
  if (early && earlyDisabledFor === itemId) return;
  advancingFor = itemId;
  const r = await api('POST', '/api/player/ended', { clientId, itemId, early });
  if (r.ok) {
    if (r.data.semProxima) {
      earlyDisabledFor = itemId; // última da lista: espera o fim de verdade (detectado abaixo)
      advancingFor = null;
    } else if (r.data.ignorado) {
      // o servidor achou cedo demais / já avançou: libera para tentar de novo, sem contar como falha
      setTimeout(() => { if (advancingFor === itemId) advancingFor = null; }, 1500);
    } else if (r.data.puladas && r.data.puladas.length) {
      toast(`Não achei no Spotify e pulei: ${r.data.puladas.join(', ')}`, 'erro');
    }
    await refreshAll();
  } else {
    // Nunca desiste: antes, 3 recusas seguidas deixavam a academia em silêncio até alguém recarregar
    if (advanceAvisado !== itemId) toast(r.data.erro || 'Não foi possível passar para a próxima música.', 'erro');
    advanceAvisado = itemId;
    setTimeout(() => { if (advancingFor === itemId) advancingFor = null; }, 4000);
  }
}

async function reportToServer() {
  if (!isOfficial || !spotifyPlayer) return;
  lastReportAt = performance.now();
  const body = { clientId, deviceId: sdkDeviceId || undefined };
  if (lastSdk && sdkMatchesNowPlaying(lastSdk)) {
    // Numa queda o SDK diz 0:00; o servidor precisa guardar onde a música parou
    const caiu = deveTocar() && lastSdk.paused;
    body.positionMs = caiu && queda.desde !== null ? Math.round(queda.pos) : lastSdk.position;
    body.durationMs = lastSdk.duration;
    body.paused = lastSdk.paused;
  } else if (deveTocar() && queda.tentativas > 0) {
    body.positionMs = Math.round(queda.pos);
    body.durationMs = snap.durationMs || 0;
    body.paused = true;
  }
  const r = await api('POST', '/api/player/report', body);
  if (r.status === 403) pollPlayer(); // perdeu o posto de oficial
}

async function officialTick() {
  if (!isOfficial) return;
  if (!spotifyPlayer) { maybeStartPlayer(); return; }
  const player = spotifyPlayer;
  let raw = null;
  // Sem conexão, o SDK pode nunca responder: 2 s sem resposta = sem estado
  try { raw = await Promise.race([player.getCurrentState(), sleep(2000).then(() => null)]); } catch { /* sem estado */ }
  if (spotifyPlayer !== player) return;
  const s = normalizeSdkState(raw);
  lastSdk = s;

  vigiarSom(s);
  vigiarPausa(s);
  vigiarDevice();

  if (s && sdkMatchesNowPlaying(s)) {
    espelharSdk(s); // progresso exato nesta tela
    const restante = s.duration - s.position;
    if (deveTocar() && CFG.ANTECIPAR_FIM_MS > 0 && !s.paused && s.duration >= CFG.MIN_DURACAO_ANTECIPAR_MS && restante <= CFG.ANTECIPAR_FIM_MS) {
      requestAdvance(snap.nowPlaying.id, true);
    }
  }

  if (performance.now() - lastReportAt >= CFG.REPORT_MS) reportToServer();
}

// O navegador atrasa os relógios de uma aba em segundo plano e sem som para 1 vez por minuto, justo
// quando o som caiu. Um relógio num Worker não sofre isso.
function relogio(fn, ms) {
  try {
    const url = URL.createObjectURL(new Blob([`setInterval(() => postMessage(0), ${ms})`], { type: 'text/javascript' }));
    const w = new Worker(url);
    let plano = null;
    w.onmessage = fn;
    w.onerror = () => { if (!plano) plano = setInterval(fn, ms); };
  } catch {
    setInterval(fn, ms);
  }
}

// O script do SDK não carregou (internet instável ao abrir a página): tenta de novo
function garantirSdk() {
  if (sdkReady || !isOfficial) return;
  const el = document.createElement('script');
  el.src = 'https://sdk.scdn.co/spotify-player.js';
  el.onerror = () => el.remove();
  document.body.appendChild(el);
}

// ------------------------------------------------------------- Spotify (conta)

async function checkSpotifyStatus() {
  const r = await api('GET', '/api/spotify/status');
  if (r.ok) {
    spotifyChecked = true;
    spotifyConnected = Boolean(r.data.connected);
    if (spotifyConnected) maybeStartPlayer();
  }
  renderStatus();
}

// ------------------------------------------------- adicionar música / importar

document.querySelectorAll('[data-tab]').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('[data-tab]').forEach((t) => t.setAttribute('aria-selected', String(t === tab)));
    document.querySelectorAll('[data-tabpanel]').forEach((p) => { p.hidden = p.dataset.tabpanel !== tab.dataset.tab; });
    const focusEl = tab.dataset.tab === 'search' ? addSearchInput : importTextArea;
    focusEl.focus();
  });
});

let addDebounceTimer = null;
let addLastQuery = '';

function renderAddHint() {
  addResultsEl.innerHTML = '<div class="add-hint">Busque no catálogo e adicione direto na lista escolhida acima.</div>';
}

function renderAddResults(resultados) {
  if (!resultados.length) {
    addResultsEl.innerHTML = addLastQuery ? `<div class="add-hint">Nada encontrado para “${escapeHtml(addLastQuery)}”.</div>` : '';
    return;
  }

  addResultsEl.innerHTML = resultados
    .map(
      (r) => `
      <div class="add-result">
        <img src="${escapeHtml(r.capaUrl || '')}" alt="" loading="lazy" />
        <div class="add-result__info">
          <div class="add-result__name" title="${escapeHtml(r.nome)}">${escapeHtml(r.nome)}</div>
          <div class="add-result__artist">${escapeHtml(r.artista)}</div>
        </div>
        <button class="btn btn--secondary btn--sm btn--icon" data-add-track-id="${escapeHtml(r.trackId)}"
                data-add-nome="${escapeHtml(r.nome)}"
                data-add-artista="${escapeHtml(r.artista)}"
                data-add-capa="${escapeHtml(r.capaUrl || '')}"
                data-add-duracao="${escapeHtml(r.duracaoMs || '')}"
                title="Adicionar na lista" aria-label="Adicionar ${escapeHtml(r.nome)} na lista">${icon('plus')}</button>
      </div>`
    )
    .join('');
}

addSearchInput.addEventListener('input', () => {
  clearTimeout(addDebounceTimer);
  const q = addSearchInput.value.trim();
  addLastQuery = q;

  if (q.length < 2) {
    renderAddHint();
    return;
  }

  addResultsEl.innerHTML = '<div class="add-hint">Buscando…</div>';
  addDebounceTimer = setTimeout(async () => {
    const r = await api('GET', `/api/search?q=${encodeURIComponent(q)}`);
    if (addLastQuery !== q) return;
    if (r.ok) renderAddResults(r.data.resultados || []);
    else addResultsEl.innerHTML = '<div class="add-hint">Erro ao buscar. Tente de novo.</div>';
  }, 350);
});

addResultsEl.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-add-track-id]');
  if (!btn || btn.disabled) return;

  btn.disabled = true;
  btn.innerHTML = icon('clock');
  btn.title = 'Adicionando…';

  const contextId = Number(addContextSelect.value);
  const r = await api('POST', '/api/queue/add', {
    contextId,
    trackId: btn.dataset.addTrackId,
    nome: btn.dataset.addNome,
    artista: btn.dataset.addArtista,
    capaUrl: btn.dataset.addCapa,
    duracaoMs: Number(btn.dataset.addDuracao) || null,
  });
  if (r.ok) {
    btn.innerHTML = icon('check');
    btn.title = 'Adicionada';
    btn.classList.add('is-done');
    const ctx = findContext(contextId);
    if (ctx && ctx.id !== (lastQueue && lastQueue.viewingContextId)) toast(`Adicionada em “${ctx.nome}”.`);
    loadQueue();
  } else {
    toast(r.data.erro || 'Não foi possível adicionar.', 'erro');
    btn.disabled = false;
    btn.innerHTML = icon('plus');
    btn.title = 'Adicionar na lista';
  }
});

importTextBtn.addEventListener('click', async () => {
  const contextId = Number(addContextSelect.value);
  const text = importTextArea.value.trim();

  if (!contextId) return toast('Escolha a lista em "Adicionar em" primeiro.', 'erro');
  if (!text) return toast('Cole uma lista de músicas primeiro.', 'erro');

  const queries = text.split('\n').map((l) => l.trim()).filter(Boolean);
  if (queries.length === 0) return;
  if (queries.length > 200) {
    return toast(`São ${queries.length} linhas: importe no máximo 200 por vez.`, 'erro');
  }

  importTextBtn.disabled = true;
  importTextBtn.textContent = `Buscando ${queries.length} ${queries.length === 1 ? 'música' : 'músicas'}…`;
  importTextStatus.textContent = 'Isso pode levar alguns segundos.';

  const r = await api('POST', '/api/spotify/mass-import-text', { contextId, queries });
  if (r.ok) {
    const d = r.data;
    let msg = `${d.importedCount} de ${d.total} músicas adicionadas.`;
    if (d.duplicadas) msg += ` ${d.duplicadas} já estavam na lista.`;
    if (d.naoEncontradas && d.naoEncontradas.length) msg += ` Não encontradas: ${d.naoEncontradas.slice(0, 5).join('; ')}${d.naoEncontradas.length > 5 ? '…' : ''}.`;
    if (d.falhas) msg += ` ${d.falhas} falharam na busca — tente de novo.`;
    importTextStatus.textContent = msg;
    if (!d.falhas) importTextArea.value = '';
    loadQueue();
  } else {
    importTextStatus.textContent = '';
    toast(r.data.erro || 'Falha ao importar a lista.', 'erro');
  }
  importTextBtn.disabled = false;
  importTextBtn.textContent = 'Importar lista';
});

// ------------------------------------------------------------------- relógio / boot

function tickClock() {
  clockEl.textContent = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

function readSpotifyParams() {
  const params = new URLSearchParams(location.search);
  if (params.has('spotify_conectado')) toast('Spotify conectado!');
  if (params.has('spotify_erro')) toast('Não foi possível conectar o Spotify (' + params.get('spotify_erro') + ').', 'erro');
  if (params.has('spotify_conectado') || params.has('spotify_erro')) {
    history.replaceState(null, '', location.pathname);
  }
}

async function boot() {
  await ensureUniqueClientId();
  qrImg.src = '/api/qrcode?' + Date.now();
  tickClock();
  readSpotifyParams();
  renderStatus();
  renderPlayer();
  renderAddHint();

  // Abre a lista desta aba (se recarregou) ou a da música que está tocando
  viewingContextId = readSavedView();
  await Promise.all([checkSpotifyStatus(), pollPlayer()]);
  if (!viewingContextId && snap && snap.nowPlaying) viewingContextId = snap.nowPlaying.contextId;
  workspaceEl.dataset.view = viewingContextId ? 'detail' : 'list';
  booted = true;
  await loadQueue();

  setInterval(tickClock, 10000);
  setInterval(pollPlayer, CFG.POLL_PLAYER_MS);
  setInterval(loadQueue, CFG.POLL_QUEUE_MS);
  setInterval(checkSpotifyStatus, CFG.POLL_SPOTIFY_MS);
  relogio(() => {
    updateProgressUi();
    officialTick();
  }, CFG.TICK_MS);
  setInterval(garantirSdk, 30000);
}

boot();
