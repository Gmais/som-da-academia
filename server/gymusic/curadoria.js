/**
 * Curadoria das playlists "Playlist Gymusic Manhã/Tarde/Noite".
 *
 * Para cada período:
 *  1. lê o perfil de quem treina naquele período (GymFit; sem ele, o perfil padrão);
 *  2. calcula o peso de cada estilo (idade x sexo x período) e quantas músicas de cada
 *     estilo a playlist deve ter (ALVO_MUSICAS no total);
 *  3. completa o que falta, procurando as músicas no Deezer (nada explícito).
 *
 * Gerenciar = completar, nunca apagar: o que a equipe adicionou à mão fica, e música
 * excluída ("Remover", "✕" ou "Excluir todas as músicas") nunca volta para nenhuma das
 * três playlists Gymusic. Roda todo dia junto com o reset diário e pelo botão
 * "Atualizar pelo perfil" do painel.
 */
const { query } = require('../db');
const catalog = require('../catalog');
const { mapLimit } = require('../util');
const { ESTILOS, ARTISTAS_FORA } = require('./estilos');
const { PERIODOS } = require('./periodos');
const { buscarPerfil, publicoDoPeriodo } = require('./perfil');

const ALVO_MUSICAS = 120; // ~7 horas de música: um período inteiro sem repetir (o reset diário devolve as tocadas)
const POR_ARTISTA_RESERVA = 2; // quando as músicas escolhidas de um estilo acabam: no máximo 2 "mais tocadas" por artista
const CONCORRENCIA_DEEZER = 2; // o Deezer aceita ~50 buscas a cada 5 s
const FRACAO_RENOVACAO = 0.3; // renovação semanal: troca 30% das músicas da curadoria
const QUARENTENA_RENOVACAO_MS = 28 * 24 * 60 * 60 * 1000; // quem saiu na renovação não volta à mesma playlist por 4 semanas

const chave = (artista, nome) => `${catalog.normalizar(artista)}|${catalog.normalizar(nome)}`;

// Axé e pagode: artistas fora de todas as playlists (ver ARTISTAS_FORA em estilos.js)
const FORA_DO_CATALOGO = new Set(ARTISTAS_FORA.map((a) => catalog.normalizar(a)));
const foraDoCatalogo = (artista) => FORA_DO_CATALOGO.has(catalog.normalizar(artista));

function embaralhar(lista) {
  const a = [...lista];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function separarSemente(s) {
  const i = s.indexOf(' - ');
  return { artista: s.slice(0, i).trim(), titulo: s.slice(i + 3).trim() };
}

/** Peso de cada estilo para o público do período (soma 1). */
function pesosDoPeriodo(publico, periodoId) {
  const brutos = ESTILOS.map((e) => {
    const idade = e.idade.reduce((s, afinidade, i) => s + afinidade * (publico.faixas[i] || 0), 0);
    const sexo = publico.feminino * e.sexo.F + publico.masculino * e.sexo.M;
    // ao quadrado: acentua o que o público prefere (com peso linear tudo ficava parecido)
    return { estilo: e, peso: (idade * sexo * (e.periodo[periodoId] || 1)) ** 2 };
  });
  const soma = brutos.reduce((s, b) => s + b.peso, 0) || 1;
  return brutos.map((b) => ({ estilo: b.estilo, share: b.peso / soma }));
}

/** Divide `total` em inteiros proporcionais às frações (maiores restos). */
function distribuir(total, fracoes) {
  const exatos = fracoes.map((f) => f * total);
  const base = exatos.map(Math.floor);
  let resto = total - base.reduce((s, x) => s + x, 0);
  const ordem = exatos.map((x, i) => [x - Math.floor(x), i]).sort((a, b) => b[0] - a[0]);
  for (let k = 0; resto > 0 && k < ordem.length; k++, resto--) base[ordem[k][1]]++;
  return base;
}

/**
 * Cria as três playlists que ainda não existem e devolve { manha: ctx, tarde: ctx, noite: ctx }.
 * Nascem no topo das listas (Manhã, Tarde, Noite); depois a equipe pode reordenar à vontade.
 */
async function garantirPlaylists() {
  const out = {};
  for (const [i, p] of PERIODOS.entries()) {
    let { rows } = await query('SELECT * FROM contexts WHERE gymusic_periodo = $1 ORDER BY id ASC LIMIT 1', [p.id]);
    if (!rows[0]) {
      const { rows: minRows } = await query(
        'SELECT COALESCE(MIN(ordem), 0) AS min_ordem FROM contexts WHERE gymusic_periodo IS NULL'
      );
      await query(
        `INSERT INTO contexts (nome, hora_inicio, hora_fim, cor, ordem, aleatorio, gymusic_periodo)
         VALUES ($1, $2, $3, $4, $5, TRUE, $6) ON CONFLICT (gymusic_periodo) DO NOTHING`,
        [p.nome, p.inicio, p.fim, p.cor, Number(minRows[0].min_ordem) - PERIODOS.length + i, p.id]
      );
      ({ rows } = await query('SELECT * FROM contexts WHERE gymusic_periodo = $1 ORDER BY id ASC LIMIT 1', [p.id]));
    }
    out[p.id] = rows[0];
  }
  return out;
}

/** O que nunca pode entrar: o que já está na playlist e tudo que foi excluído de qualquer playlist Gymusic. */
async function bloqueios(contextId) {
  const { rows: daLista } = await query('SELECT track_id, nome, artista FROM queue_items WHERE context_id = $1', [contextId]);
  const { rows: removidas } = await query(
    `SELECT q.track_id, q.nome, q.artista FROM queue_items q JOIN contexts c ON c.id = q.context_id
     WHERE q.status = 'removida' AND c.gymusic_periodo IS NOT NULL`
  );
  const { rows: excluidas } = await query('SELECT track_id, nome, artista FROM musicas_excluidas');
  // saíram desta playlist na renovação semanal há menos de 4 semanas: ainda não podem voltar
  const { rows: quarentena } = await query(
    'SELECT track_id, nome, artista FROM musicas_renovadas WHERE context_id = $1 AND saiu_em > $2',
    [contextId, Date.now() - QUARENTENA_RENOVACAO_MS]
  );
  const todas = [...daLista, ...removidas, ...excluidas, ...quarentena];
  return {
    ids: new Set(todas.map((r) => String(r.track_id))),
    nomes: new Set(todas.map((r) => chave(r.artista, r.nome))),
  };
}

async function preencherEstilo(estilo, falta, bloq, deadline) {
  const novos = [];
  const usar = (t) => {
    if (!t || foraDoCatalogo(t.artista) || bloq.ids.has(t.trackId) || bloq.nomes.has(chave(t.artista, t.nome))) return false;
    bloq.ids.add(t.trackId); // reserva já: outro estilo rodando junto não pega a mesma
    bloq.nomes.add(chave(t.artista, t.nome));
    novos.push({ ...t, estilo: estilo.id });
    return true;
  };

  const sementes = embaralhar(estilo.musicas.map(separarSemente)).filter(
    (s) => !foraDoCatalogo(s.artista) && !bloq.nomes.has(chave(s.artista, s.titulo))
  );
  for (const s of sementes) {
    if (novos.length >= falta || Date.now() > deadline) break;
    try {
      usar(await catalog.findTrack(s.artista, s.titulo));
    } catch (err) {
      console.warn(`[gymusic] busca falhou (${s.artista} - ${s.titulo}): ${err.message}`);
    }
  }

  if (novos.length < falta && estilo.reserva) {
    // Reserva: as mais tocadas dos mesmos artistas (só nos estilos em que isso funciona; nos outros
    // viriam as baladas, e é melhor a playlist ficar com menos músicas do que com as erradas)
    const artistas = embaralhar([...new Set(estilo.musicas.map((s) => separarSemente(s).artista))]);
    for (const artista of artistas) {
      if (novos.length >= falta || Date.now() > deadline) break;
      let tops = [];
      try {
        tops = await catalog.artistTopTracks(artista, 15);
      } catch (err) {
        console.warn(`[gymusic] mais tocadas de ${artista} falhou: ${err.message}`);
      }
      let n = 0;
      for (const t of tops) {
        if (n >= POR_ARTISTA_RESERVA || novos.length >= falta) break;
        if (usar(t)) n++;
      }
    }
  }
  return novos;
}

/** Completa uma playlist conforme o perfil. Devolve o resumo gravado em contexts.gymusic_info. */
async function curarPeriodo(ctx, periodoId, perfil, { deadline, renovadoEm = null }) {
  const publico = publicoDoPeriodo(perfil, periodoId);
  const pesos = pesosDoPeriodo(publico, periodoId);
  const metas = distribuir(ALVO_MUSICAS, pesos.map((p) => p.share));

  // Estilo que saiu do catálogo (ex.: sertanejo): tira da playlist o que a curadoria colocou dele.
  // Não vira exclusão; só não volta porque o estilo não existe mais. Fica a música tocando agora.
  const idsEstilos = ESTILOS.map((e) => e.id);
  const { rowCount: descontinuadas } = await query(
    `DELETE FROM queue_items WHERE context_id = $1 AND estilo IS NOT NULL AND status IN ('pendente', 'tocada')
     AND estilo NOT IN (${idsEstilos.map((_, i) => `$${i + 2}`).join(', ')})`,
    [ctx.id, ...idsEstilos]
  );
  if (descontinuadas) await query('UPDATE player_state SET next_item_id = NULL WHERE id = 1');

  // Artista de axé/pagode (ARTISTAS_FORA): tira da playlist o que a curadoria colocou dele. Só as
  // pendentes e já tocadas; a música tocando agora termina.
  const { rows: curadas } = await query(
    "SELECT id, artista FROM queue_items WHERE context_id = $1 AND estilo IS NOT NULL AND status IN ('pendente', 'tocada')",
    [ctx.id]
  );
  const foraIds = curadas.filter((r) => foraDoCatalogo(r.artista)).map((r) => Number(r.id));
  if (foraIds.length) {
    await query(`DELETE FROM queue_items WHERE id IN (${foraIds.map((_, i) => `$${i + 1}`).join(', ')})`, foraIds);
    await query('UPDATE player_state SET next_item_id = NULL WHERE id = 1');
  }

  const { rows: ativos } = await query(
    "SELECT estilo FROM queue_items WHERE context_id = $1 AND status <> 'removida'",
    [ctx.id]
  );
  const porEstilo = {};
  for (const r of ativos) if (r.estilo) porEstilo[r.estilo] = (porEstilo[r.estilo] || 0) + 1;

  const vagas = Math.max(0, ALVO_MUSICAS - ativos.length);
  const faltas = pesos.map((p, i) => Math.max(0, metas[i] - (porEstilo[p.estilo.id] || 0)));
  // Faltas somam pelo menos as vagas; corta das maiores até caber (músicas da equipe também ocupam vaga)
  let excesso = faltas.reduce((s, x) => s + x, 0) - vagas;
  while (excesso > 0) {
    const i = faltas.indexOf(Math.max(...faltas));
    faltas[i]--;
    excesso--;
  }

  const bloq = await bloqueios(ctx.id);
  const tarefas = pesos.map((p, i) => ({ estilo: p.estilo, falta: faltas[i] })).filter((t) => t.falta > 0);
  const resultados = (await mapLimit(tarefas, CONCORRENCIA_DEEZER, (t) => preencherEstilo(t.estilo, t.falta, bloq, deadline))).map(
    (r) => (r.ok ? r.valor : [])
  );

  // Intercala os estilos (no modo sequencial a lista não fica em blocos de um estilo só)
  const novos = [];
  for (let k = 0; resultados.some((r) => r[k]); k++) for (const r of resultados) if (r[k]) novos.push(r[k]);

  // Um INSERT só, com todas as linhas: o banco (pooler do Supabase) aceita poucas conexões ao mesmo
  // tempo, divididas com as telas do painel; gravar em paralelo estourava o limite e perdia músicas.
  const agora = Date.now();
  if (novos.length) {
    const params = [];
    const linhas = novos.map((t, i) => {
      params.push(ctx.id, t.trackId, t.nome, t.artista, t.capaUrl, t.duracaoMs, agora + i, t.estilo);
      const b = i * 8;
      return `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, 'pendente', $${b + 7}, $${b + 7}, $${b + 8})`;
    });
    await query(
      `INSERT INTO queue_items (context_id, track_id, nome, artista, capa_url, duracao_ms, status, criado_em, atualizado_em, estilo)
       VALUES ${linhas.join(', ')}`,
      params
    );
  }
  const adicionadas = novos.length;

  const faltou = faltas.reduce((s, x) => s + x, 0) - adicionadas;
  const info = {
    fonte: perfil.fonte,
    motivo: perfil.motivo || null,
    dias: perfil.dias,
    dadosReais: publico.dadosReais,
    visitas: publico.visitas,
    feminino_pct: publico.feminino_pct,
    idade_mediana: publico.mediana,
    estilos: pesos
      .map((p) => ({ id: p.estilo.id, nome: p.estilo.nome, pct: Math.round(p.share * 100) }))
      .filter((e) => e.pct > 0)
      .sort((a, b) => b.pct - a.pct),
    alvo: ALVO_MUSICAS,
    total: ativos.length + adicionadas,
    adicionadas,
    incompleta: faltou > 0,
    atualizado_em: agora,
    // última renovação semanal (mantida entre as rodadas diárias)
    renovado_em: renovadoEm || (ctx.gymusic_info && ctx.gymusic_info.renovado_em) || null,
  };
  await query('UPDATE contexts SET gymusic_info = $1 WHERE id = $2', [JSON.stringify(info), ctx.id]);
  return info;
}

/**
 * Cria (se preciso) e completa as playlists. `periodos` limita a quais; a mais vazia vai primeiro.
 * `limiteMs`: tempo máximo (a função do Vercel tem 60 s); o que faltar fica para a próxima rodada.
 */
async function curar({ periodos = PERIODOS.map((p) => p.id), limiteMs = 45000, perfil = null } = {}) {
  const inicio = Date.now();
  const deadline = inicio + limiteMs;
  const ctxs = await garantirPlaylists();
  const perfilUsado = perfil || (await buscarPerfil());

  const { rows: contagens } = await query(
    "SELECT context_id, COUNT(*) AS n FROM queue_items WHERE status <> 'removida' GROUP BY context_id"
  );
  const total = (id) => Number((contagens.find((c) => c.context_id === id) || {}).n || 0);
  const ordem = periodos.filter((p) => ctxs[p]).sort((a, b) => total(ctxs[a].id) - total(ctxs[b].id));

  const resultado = { fonte: perfilUsado.fonte, motivo: perfilUsado.motivo || null, playlists: {} };
  for (const p of ordem) {
    if (Date.now() > deadline - 3000) {
      resultado.playlists[p] = { pulada: true, motivo: 'sem tempo nesta rodada' };
      continue;
    }
    resultado.playlists[p] = { contextId: ctxs[p].id, nome: ctxs[p].nome, ...(await curarPeriodo(ctxs[p], p, perfilUsado, { deadline })) };
  }
  return resultado;
}

/**
 * Remonta uma playlist do zero pelo perfil atual: tira só as músicas que a curadoria colocou
 * (pendentes ou já tocadas) e monta de novo. Ficam: a música tocando agora, as adicionadas pela
 * equipe ou pelos alunos (sem estilo) e as excluídas (continuam bloqueadas para sempre).
 * As retiradas NÃO viram excluídas: se combinarem com o perfil, podem voltar.
 */
async function remontar(periodo, { limiteMs = 50000 } = {}) {
  const ctxs = await garantirPlaylists();
  const ctx = ctxs[periodo];
  const { rowCount } = await query(
    "DELETE FROM queue_items WHERE context_id = $1 AND estilo IS NOT NULL AND status IN ('pendente', 'tocada')",
    [ctx.id]
  );
  // a "próxima" guardada no modo aleatório pode ter sido uma das retiradas
  await query('UPDATE player_state SET next_item_id = NULL WHERE id = 1');
  const resultado = await curar({ periodos: [periodo], limiteMs });
  return { ...resultado, retiradas: rowCount };
}

/**
 * Renovação semanal: em cada playlist, troca FRACAO_RENOVACAO das músicas que a curadoria colocou
 * por músicas novas, seguindo o perfil atual. Saem primeiro as dos estilos que passaram da conta
 * (o público mudou), depois as demais por sorteio. Não mexe na música tocando, nas adicionadas pela
 * equipe/alunos nem nas excluídas. Quem sai fica 4 semanas sem voltar àquela playlist (quarentena),
 * e depois pode voltar: renovação não é exclusão.
 */
async function renovar({ fracao = FRACAO_RENOVACAO, limiteMs = 50000, perfil = null } = {}) {
  const deadline = Date.now() + limiteMs;
  const ctxs = await garantirPlaylists();
  const perfilUsado = perfil || (await buscarPerfil());
  const resultado = { fonte: perfilUsado.fonte, motivo: perfilUsado.motivo || null, playlists: {} };

  for (const p of PERIODOS) {
    const ctx = ctxs[p.id];
    if (Date.now() > deadline - 5000) {
      // sem tempo: a rodada diária completa o que faltar
      resultado.playlists[p.id] = { pulada: true, motivo: 'sem tempo nesta rodada' };
      continue;
    }
    const { rows } = await query(
      "SELECT id, track_id, nome, artista, estilo FROM queue_items WHERE context_id = $1 AND estilo IS NOT NULL AND status IN ('pendente', 'tocada')",
      [ctx.id]
    );
    const quantas = Math.round(rows.length * fracao);

    // quanto cada estilo passou da conta no perfil de agora
    const pesos = pesosDoPeriodo(publicoDoPeriodo(perfilUsado, p.id), p.id);
    const metas = distribuir(ALVO_MUSICAS, pesos.map((x) => x.share));
    const sobra = {};
    pesos.forEach((x, i) => {
      sobra[x.estilo.id] = -metas[i];
    });
    for (const r of rows) sobra[r.estilo] = (sobra[r.estilo] || 0) + 1;

    const sorteio = embaralhar(rows);
    const saem = [];
    for (const r of sorteio) {
      if (saem.length >= quantas) break;
      if (sobra[r.estilo] > 0) {
        saem.push(r);
        sobra[r.estilo]--;
      }
    }
    for (const r of sorteio) {
      if (saem.length >= quantas) break;
      if (!saem.includes(r)) saem.push(r);
    }

    const agora = Date.now();
    if (saem.length) {
      const params = [];
      const linhas = saem.map((r, i) => {
        params.push(ctx.id, String(r.track_id), r.nome, r.artista, agora);
        const b = i * 5;
        return `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5})`;
      });
      await query(
        `INSERT INTO musicas_renovadas (context_id, track_id, nome, artista, saiu_em) VALUES ${linhas.join(', ')}
         ON CONFLICT (context_id, track_id) DO UPDATE SET saiu_em = EXCLUDED.saiu_em`,
        params
      );
      const ids = saem.map((r) => Number(r.id));
      await query(`DELETE FROM queue_items WHERE id IN (${ids.map((_, i) => `$${i + 1}`).join(', ')})`, ids);
      await query('UPDATE player_state SET next_item_id = NULL WHERE id = 1');
    }
    const info = await curarPeriodo(ctx, p.id, perfilUsado, { deadline, renovadoEm: agora });
    resultado.playlists[p.id] = { contextId: ctx.id, nome: ctx.nome, trocadas: saem.length, ...info };
  }
  return resultado;
}

module.exports = {
  curar,
  remontar,
  renovar,
  garantirPlaylists,
  pesosDoPeriodo,
  distribuir,
  foraDoCatalogo,
  ALVO_MUSICAS,
  FRACAO_RENOVACAO,
};
