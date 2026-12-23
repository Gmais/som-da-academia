'use strict';

const ICONS = '/shared/icons.svg';
const searchInput = document.getElementById('search-input');
const matriculaInput = document.getElementById('matricula-input');
const matriculaWrap = document.getElementById('matricula-wrap');
const matriculaHelp = document.getElementById('matricula-help');
const resultsEl = document.getElementById('results');
const toastsEl = document.getElementById('toasts');
const HELP_PADRAO = matriculaHelp.textContent;

let debounceTimer = null;
let lastQuery = '';

function icon(name, cls = '') {
  return `<svg class="icon ${cls}" aria-hidden="true"><use href="${ICONS}#${name}"/></svg>`;
}

function fmtDuration(ms) {
  if (!ms) return '--:--';
  const totalSec = Math.round(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${String(sec).padStart(2, '0')}`;
}

// Escapa também aspas: os textos vão para dentro de atributos (data-nome="...") e
// um título com " (ex.: "Heroes") quebrava o botão Sugerir.
function escapeHtml(v) {
  return String(v === null || v === undefined ? '' : v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(message, type = 'ok') {
  const el = document.createElement('div');
  el.className = type === 'erro' ? 'toast toast--error' : 'toast';
  el.setAttribute('role', type === 'erro' ? 'alert' : 'status');
  el.innerHTML = `${icon(type === 'erro' ? 'alert' : 'check')}<div class="toast__msg"></div>`;
  el.querySelector('.toast__msg').textContent = message;
  toastsEl.appendChild(el);
  while (toastsEl.children.length > 2) toastsEl.firstElementChild.remove();
  setTimeout(() => {
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), 200);
  }, type === 'erro' ? 6000 : 4500);
}

// ------------------------------------------------------------ matrícula

function readMatricula() {
  try { return localStorage.getItem('gm_matricula') || ''; } catch { return ''; }
}

function saveMatricula(m) {
  try { localStorage.setItem('gm_matricula', m); } catch { /* sem storage */ }
}

function matriculaValida() {
  return /^\d{4}$/.test(matriculaInput.value.trim());
}

function renderMatricula(erro = false) {
  const ok = matriculaValida();
  matriculaWrap.classList.toggle('is-valid', ok);
  matriculaWrap.classList.toggle('is-error', erro && !ok);
  matriculaHelp.classList.toggle('is-error', erro && !ok);
  matriculaHelp.textContent = erro && !ok ? 'Digite sua matrícula com 4 números para sugerir.' : HELP_PADRAO;
}

matriculaInput.addEventListener('input', () => {
  const digits = matriculaInput.value.replace(/\D/g, '').slice(0, 4);
  if (digits !== matriculaInput.value) matriculaInput.value = digits;
  renderMatricula(matriculaWrap.classList.contains('is-error'));
  if (matriculaValida()) saveMatricula(digits);
});

matriculaInput.value = readMatricula();
renderMatricula();

document.getElementById('form').addEventListener('submit', (e) => {
  e.preventDefault();
  searchInput.blur(); // fecha o teclado do celular para mostrar os resultados
});

// ------------------------------------------------------------ tocando agora

async function loadNowPlaying() {
  const nowEl = document.getElementById('now');
  try {
    const res = await fetch('/api/player');
    if (!res.ok) throw new Error(String(res.status));
    const data = await res.json();
    const np = data.nowPlaying;
    nowEl.hidden = !np;
    if (!np) return;
    document.getElementById('now-title').textContent = np.nome || '';
    document.getElementById('now-artist').textContent = np.artista || '';
    const cover = document.getElementById('now-cover');
    if (np.capaUrl) { if (cover.getAttribute('src') !== np.capaUrl) cover.src = np.capaUrl; cover.hidden = false; } else { cover.hidden = true; }
    nowEl.querySelector('.eq').classList.toggle('eq--paused', Boolean(data.paused));
  } catch {
    nowEl.hidden = true;
  }
}

// ------------------------------------------------------------ busca

function renderHint() {
  resultsEl.innerHTML = `<div class="hint-box"><strong>O que você quer ouvir no treino?</strong>Busque pelo nome da música ou do artista.</div>`;
}

function renderSkeleton() {
  resultsEl.innerHTML = Array.from({ length: 3 }, () => `
    <div class="result result--skeleton" aria-hidden="true">
      <div class="result__cover"></div>
      <div class="result__info"><div class="sk" style="width:70%"></div><div class="sk" style="width:45%"></div></div>
    </div>`).join('');
}

function renderResults(resultados) {
  if (!resultados.length) {
    resultsEl.innerHTML = lastQuery
      ? `<div class="hint-box"><strong>Nada encontrado</strong>Tente outro nome de música ou artista.</div>`
      : '';
    return;
  }

  resultsEl.innerHTML = resultados
    .map(
      (r) => `
      <div class="result">
        <img class="result__cover" src="${escapeHtml(r.capaUrl || '')}" alt="" loading="lazy" />
        <div class="result__info">
          <div class="result__name">${escapeHtml(r.nome)}</div>
          <div class="result__artist">${escapeHtml(r.artista)} · <span class="result__duration">${fmtDuration(r.duracaoMs)}</span></div>
        </div>
        <button class="btn btn--primary" data-track-id="${escapeHtml(r.trackId)}"
                data-nome="${escapeHtml(r.nome)}"
                data-artista="${escapeHtml(r.artista)}"
                data-capa="${escapeHtml(r.capaUrl || '')}"
                data-duracao="${escapeHtml(r.duracaoMs || '')}">Sugerir</button>
      </div>`
    )
    .join('');
}

searchInput.addEventListener('input', () => {
  clearTimeout(debounceTimer);
  const q = searchInput.value.trim();
  lastQuery = q;

  if (q.length < 2) {
    renderHint();
    return;
  }

  renderSkeleton();
  debounceTimer = setTimeout(async () => {
    try {
      const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
      const data = await res.json();
      if (lastQuery === q) renderResults(data.resultados || []);
    } catch {
      if (lastQuery === q) resultsEl.innerHTML = '<div class="hint-box"><strong>Erro ao buscar</strong>Confira a internet e tente de novo.</div>';
    }
  }, 350);
});

// ------------------------------------------------------------ sugerir

resultsEl.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-track-id]');
  if (!btn || btn.disabled) return;

  const matricula = matriculaInput.value.trim();
  if (!/^\d{4}$/.test(matricula)) {
    renderMatricula(true);
    matriculaInput.focus();
    matriculaInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
    showToast('Digite sua matrícula com 4 números para sugerir.', 'erro');
    return;
  }

  btn.disabled = true;
  btn.textContent = 'Enviando…';

  try {
    const res = await fetch('/api/queue/suggestions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        trackId: btn.dataset.trackId,
        nome: btn.dataset.nome,
        artista: btn.dataset.artista,
        capaUrl: btn.dataset.capa,
        duracaoMs: Number(btn.dataset.duracao) || null,
        matricula: matricula,
      }),
    });
    const data = await res.json();

    if (!res.ok) {
      showToast(data.erro || 'Não foi possível enviar a sugestão.', 'erro');
      btn.disabled = false;
      btn.textContent = 'Sugerir';
      return;
    }

    saveMatricula(matricula);
    showToast(`Sugestão enviada! Ela é a ${data.posicaoNaFila}ª da fila de pedidos.`);
    btn.innerHTML = `${icon('check', 'icon--sm')} Enviada`;
    btn.classList.add('is-done');
  } catch {
    showToast('Erro de conexão. Tente de novo.', 'erro');
    btn.disabled = false;
    btn.textContent = 'Sugerir';
  }
});

renderHint();
loadNowPlaying();
setInterval(loadNowPlaying, 1000 * 20);
