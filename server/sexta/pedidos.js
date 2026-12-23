/**
 * Pedidos da Playlist de Sexta (card "Minha Música" do GymFit).
 *
 * - Cada aluno tem até 3 pedidos "aguardando" ao mesmo tempo. Ele escolhe o período (manhã, tarde,
 *   noite) e a música entra na lista de sexta daquele período.
 * - Vários alunos pedindo a mesma música no mesmo período = uma linha só em queue_items
 *   (toca uma vez e sai do pedido de todos).
 * - Quando a música começa a tocar numa sexta, o pedido vira "tocou" e libera a vaga
 *   (player.js chama marcarTocou). Fora da sexta, tocar não conta.
 * - A equipe remover a música (✕, "Remover", "Excluir todas as músicas") = pedido "removida", e
 *   a música não pode ser pedida de novo para a Playlist de Sexta.
 * - Ordem da fila: por ordem de chegada, intercalando alunos (o 2º pedido de alguém só toca depois
 *   do 1º pedido de todo mundo). A ordem fica em queue_items.criado_em, que é o que o player usa.
 *
 * Status do pedido: aguardando | tocou | removida | cancelada (pelo aluno) | indisponivel (sem versão no Spotify)
 */
const { query, transaction } = require('../db');
const { getTrack } = require('../catalog');
const { resolveTrackUri } = require('../spotifyAuth');
const { PLAYLISTS_SEXTA, ROTULO, LIMITE_POR_ALUNO, sextaDoPedido, criarListasQueFaltam } = require('./periodos');

// pg_advisory_xact_lock: um pedido (ou cancelamento) por vez, para o limite de 3 e a música
// repetida não escaparem de duas requisições ao mesmo tempo.
const TRAVA_PEDIDOS = 774411;
const HISTORICO = 10;

class PedidoError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const num = (v) => (v === null || v === undefined ? null : Number(v));

/** { manha: ctx, tarde: ctx, noite: ctx } — as três listas de sexta (cria as que faltarem). */
async function listasSexta(q = query) {
  let { rows } = await q('SELECT * FROM contexts WHERE sexta_periodo IS NOT NULL');
  if (rows.length < PLAYLISTS_SEXTA.length) {
    await criarListasQueFaltam(q);
    ({ rows } = await q('SELECT * FROM contexts WHERE sexta_periodo IS NOT NULL'));
  }
  return Object.fromEntries(rows.map((r) => [r.sexta_periodo, r]));
}

function view(p, extra = {}) {
  return {
    id: p.id,
    periodo: p.periodo,
    periodoNome: ROTULO[p.periodo] || p.periodo,
    trackId: p.track_id,
    nome: p.nome,
    artista: p.artista,
    capaUrl: p.capa_url || null,
    status: p.status,
    criadoEm: num(p.criado_em),
    tocouEm: num(p.tocou_em),
    atualizadoEm: num(p.atualizado_em),
    sexta: p.status === 'aguardando' ? sextaDoPedido(p.periodo) : null,
    posicao: null,
    tocandoAgora: false,
    ...extra,
  };
}

/**
 * Reordena a fila de uma lista de sexta: ordem de chegada, intercalando alunos.
 * Música sem pedido esperando (posta pela equipe) conta como um "aluno" só dela.
 */
async function reordenar(contextId, q = query) {
  const { rows } = await q(
    `SELECT qi.id, qi.criado_em, p.aluno_id, p.criado_em AS pedido_em
       FROM queue_items qi
       LEFT JOIN LATERAL (
         SELECT aluno_id, criado_em FROM pedidos_sexta
          WHERE queue_item_id = qi.id AND status = 'aguardando'
          ORDER BY criado_em ASC, id ASC LIMIT 1
       ) p ON TRUE
      WHERE qi.context_id = $1 AND qi.status = 'pendente'`,
    [contextId]
  );
  if (rows.length < 2) return 0;

  const porAluno = new Map();
  for (const r of rows) {
    const chave = r.aluno_id ? `aluno:${r.aluno_id}` : `item:${r.id}`;
    const em = Number(r.pedido_em !== null && r.pedido_em !== undefined ? r.pedido_em : r.criado_em);
    if (!porAluno.has(chave)) porAluno.set(chave, []);
    porAluno.get(chave).push({ id: r.id, em });
  }
  const ordem = [];
  for (const lista of porAluno.values()) {
    lista.sort((a, b) => a.em - b.em || a.id - b.id);
    lista.forEach((x, rodada) => ordem.push({ ...x, rodada }));
  }
  ordem.sort((a, b) => a.rodada - b.rodada || a.em - b.em || a.id - b.id);

  const base = Math.min(...rows.map((r) => Number(r.criado_em)));
  const atual = new Map(rows.map((r) => [r.id, Number(r.criado_em)]));
  const mudar = ordem.map((x, i) => ({ id: x.id, criado: base + i })).filter((x) => atual.get(x.id) !== x.criado);
  if (!mudar.length) return 0;
  await q(
    `UPDATE queue_items AS qi SET criado_em = v.criado
       FROM unnest($1::int[], $2::bigint[]) AS v(id, criado)
      WHERE qi.id = v.id`,
    [mudar.map((x) => x.id), mudar.map((x) => x.criado)]
  );
  // a "próxima" guardada pelo modo aleatório pode ter mudado de lugar
  await q('UPDATE player_state SET next_item_id = NULL WHERE id = 1');
  return mudar.length;
}

/** O card do aluno: pedidos esperando (com a posição na fila) e os últimos que saíram. */
async function pedidosDoAluno(alunoId) {
  const { rows: aguardando } = await query(
    `SELECT p.*, qi.status AS item_status, qi.context_id AS item_context, qi.criado_em AS item_ordem
       FROM pedidos_sexta p LEFT JOIN queue_items qi ON qi.id = p.queue_item_id
      WHERE p.aluno_id = $1 AND p.status = 'aguardando'
      ORDER BY p.criado_em ASC, p.id ASC`,
    [String(alunoId)]
  );
  const lista = [];
  for (const p of aguardando) {
    let posicao = null;
    if (p.item_status === 'pendente') {
      const { rows } = await query(
        `SELECT COUNT(*) AS n FROM queue_items
          WHERE context_id = $1 AND status = 'pendente' AND (criado_em < $2 OR (criado_em = $2 AND id <= $3))`,
        [p.item_context, p.item_ordem, p.queue_item_id]
      );
      posicao = Number(rows[0].n);
    }
    lista.push(view(p, { posicao, tocandoAgora: p.item_status === 'tocando' }));
  }
  const { rows: historico } = await query(
    `SELECT * FROM pedidos_sexta
      WHERE aluno_id = $1 AND status IN ('tocou', 'removida', 'indisponivel')
      ORDER BY atualizado_em DESC, id DESC LIMIT $2`,
    [String(alunoId), HISTORICO]
  );
  return {
    limite: LIMITE_POR_ALUNO,
    periodos: PLAYLISTS_SEXTA.map((p) => ({ id: p.id, nome: p.rotulo, inicio: p.inicio, fim: p.fim, sexta: sextaDoPedido(p.id) })),
    aguardando: lista,
    historico: historico.map((p) => view(p)),
  };
}

/** Um pedido novo. Lança PedidoError com a mensagem para o aluno quando não dá. */
async function criarPedido({ alunoId, alunoNome = null, matricula = null, periodo, trackId }) {
  if (!PLAYLISTS_SEXTA.some((p) => p.id === periodo)) {
    throw new PedidoError(400, 'Escolha o período: manhã, tarde ou noite.');
  }
  const aluno = String(alunoId);

  // Confere o limite antes de consultar o Deezer e o Spotify (de novo, com trava, na transação)
  const { rows: antes } = await query("SELECT COUNT(*) AS n FROM pedidos_sexta WHERE aluno_id = $1 AND status = 'aguardando'", [aluno]);
  if (Number(antes[0].n) >= LIMITE_POR_ALUNO) throw limiteAtingido();

  let track;
  try {
    track = await getTrack(trackId);
  } catch (err) {
    console.error('[sexta] Deezer:', err.message);
    throw new PedidoError(502, 'Não foi possível consultar a música agora. Tente de novo em instantes.');
  }
  if (!track) throw new PedidoError(422, 'Essa música não pode ser pedida (não foi encontrada ou tem conteúdo explícito). Escolha outra.');

  // Só entra o que o Spotify da academia consegue tocar. Se o Spotify não responder, aceita:
  // o player procura de novo na hora de tocar.
  let uri = null;
  let conferiu = false;
  try {
    uri = await resolveTrackUri(track.nome, track.artista);
    conferiu = true;
  } catch (err) {
    console.error('[sexta] Spotify:', err.message);
  }
  if (conferiu && !uri) {
    throw new PedidoError(422, 'Essa música não está no Spotify da academia. Escolha outra versão ou outra música.');
  }

  return transaction(async (q) => {
    await q('SELECT pg_advisory_xact_lock($1)', [TRAVA_PEDIDOS]);
    const { rows: meus } = await q("SELECT track_id FROM pedidos_sexta WHERE aluno_id = $1 AND status = 'aguardando'", [aluno]);
    if (meus.length >= LIMITE_POR_ALUNO) throw limiteAtingido();
    if (meus.some((r) => r.track_id === track.trackId)) {
      throw new PedidoError(409, 'Você já pediu essa música. Ela continua na fila da sexta.');
    }
    const { rows: barrada } = await q(
      `SELECT 1 FROM pedidos_sexta WHERE track_id = $1 AND status = 'removida'
       UNION ALL
       SELECT 1 FROM queue_items qi JOIN contexts c ON c.id = qi.context_id
        WHERE qi.track_id = $1 AND qi.status = 'removida' AND c.sexta_periodo IS NOT NULL
       LIMIT 1`,
      [track.trackId]
    );
    if (barrada.length) throw new PedidoError(409, 'Essa música foi retirada da Playlist de Sexta pela equipe. Escolha outra.');

    const ctx = (await listasSexta(q))[periodo];
    const agora = Date.now();
    const { rows: existentes } = await q(
      `SELECT id, status FROM queue_items
        WHERE context_id = $1 AND track_id = $2 AND status IN ('pendente', 'tocando', 'tocada')
        ORDER BY (status = 'pendente') DESC, (status = 'tocando') DESC, id ASC LIMIT 1`,
      [ctx.id, track.trackId]
    );
    let itemId;
    if (existentes[0]) {
      // a mesma música já está na lista: o pedido vai junto (toca uma vez, sai de todos)
      itemId = existentes[0].id;
      if (existentes[0].status === 'tocada') {
        // já tocou hoje, mas tem pedido novo: volta para a fila
        await q("UPDATE queue_items SET status = 'pendente', criado_em = $1, atualizado_em = $1 WHERE id = $2", [agora, itemId]);
      }
    } else {
      const { rows } = await q(
        `INSERT INTO queue_items
          (context_id, track_id, nome, artista, capa_url, duracao_ms, status, criado_em, atualizado_em, matricula, spotify_uri)
         VALUES ($1, $2, $3, $4, $5, $6, 'pendente', $7, $7, $8, $9) RETURNING id`,
        [ctx.id, track.trackId, track.nome, track.artista, track.capaUrl, track.duracaoMs || null, agora, matricula ? String(matricula) : null, uri]
      );
      itemId = rows[0].id;
    }
    const { rows: novo } = await q(
      `INSERT INTO pedidos_sexta
        (aluno_id, aluno_nome, matricula, periodo, track_id, nome, artista, capa_url, duracao_ms, queue_item_id, status, criado_em, atualizado_em)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'aguardando', $11, $11) RETURNING *`,
      [aluno, alunoNome, matricula ? String(matricula) : null, periodo, track.trackId, track.nome, track.artista, track.capaUrl, track.duracaoMs || null, itemId, agora]
    );
    await reordenar(ctx.id, q);
    return view(novo[0]);
  });
}

function limiteAtingido() {
  return new PedidoError(
    409,
    `Você já tem ${LIMITE_POR_ALUNO} músicas na Playlist de Sexta. Quando uma delas tocar (ou se você cancelar uma), pode pedir outra.`
  );
}

/** O aluno desiste de um pedido: libera a vaga; a música sai da lista se ninguém mais pediu. */
async function cancelarPedido(alunoId, pedidoId) {
  const id = Number(pedidoId);
  if (!Number.isInteger(id) || id <= 0) throw new PedidoError(400, 'Pedido inválido.');
  return transaction(async (q) => {
    await q('SELECT pg_advisory_xact_lock($1)', [TRAVA_PEDIDOS]);
    const { rows } = await q('SELECT * FROM pedidos_sexta WHERE id = $1 AND aluno_id = $2', [id, String(alunoId)]);
    const p = rows[0];
    if (!p) throw new PedidoError(404, 'Pedido não encontrado.');
    if (p.status !== 'aguardando') throw new PedidoError(409, 'Esse pedido já saiu da fila.');
    await q("UPDATE pedidos_sexta SET status = 'cancelada', atualizado_em = $1 WHERE id = $2", [Date.now(), id]);

    if (p.queue_item_id) {
      const { rows: item } = await q('SELECT id, status, context_id FROM queue_items WHERE id = $1', [p.queue_item_id]);
      const { rows: outros } = await q(
        "SELECT 1 FROM pedidos_sexta WHERE queue_item_id = $1 AND status = 'aguardando' LIMIT 1",
        [p.queue_item_id]
      );
      if (item[0] && item[0].status === 'pendente' && !outros.length) {
        await q('DELETE FROM queue_items WHERE id = $1', [item[0].id]);
        await q('UPDATE player_state SET next_item_id = NULL WHERE id = 1 AND next_item_id = $1', [item[0].id]);
        await reordenar(item[0].context_id, q);
      }
    }
    return { ok: true };
  });
}

/** A música começou a tocar numa sexta: os pedidos dela saem da fila de cada aluno. */
async function marcarTocou(itemId, agora = Date.now(), q = query) {
  const { rowCount } = await q(
    "UPDATE pedidos_sexta SET status = 'tocou', tocou_em = $2, atualizado_em = $2 WHERE queue_item_id = $1 AND status = 'aguardando'",
    [itemId, agora]
  );
  return rowCount;
}

/** A equipe tirou estas músicas da lista: os pedidos esperando viram "removida". */
async function aoRemover(itemIds, q = query) {
  const ids = (itemIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0);
  if (!ids.length) return 0;
  const { rowCount } = await q(
    "UPDATE pedidos_sexta SET status = 'removida', atualizado_em = $2 WHERE queue_item_id = ANY($1::int[]) AND status = 'aguardando'",
    [ids, Date.now()]
  );
  return rowCount;
}

/** Na hora de tocar, a música não tem versão no Spotify: sai da lista e o aluno fica sabendo. */
async function semVersao(itemId, q = query) {
  const agora = Date.now();
  await q("UPDATE queue_items SET status = 'arquivada', atualizado_em = $2 WHERE id = $1", [itemId, agora]);
  await q(
    "UPDATE pedidos_sexta SET status = 'indisponivel', atualizado_em = $2 WHERE queue_item_id = $1 AND status = 'aguardando'",
    [itemId, agora]
  );
}

/**
 * Fechamento do dia (reset das 23:59). As listas de sexta ficam fora do reset geral:
 * o que tocou (os pedidos já saíram) é arquivado e some da lista; o que ainda tem pedido
 * esperando (tocou fora da sexta, ou foi marcado "tocada" sem tocar) volta para a fila.
 */
async function fecharDia(q = query) {
  const { rows } = await q(
    `UPDATE queue_items AS qi
        SET status = CASE WHEN EXISTS (
              SELECT 1 FROM pedidos_sexta p WHERE p.queue_item_id = qi.id AND p.status = 'aguardando'
            ) THEN 'pendente' ELSE 'arquivada' END,
            atualizado_em = $1
       FROM contexts c
      WHERE c.id = qi.context_id AND c.sexta_periodo IS NOT NULL AND qi.status = 'tocada'
      RETURNING qi.status, qi.context_id`,
    [Date.now()]
  );
  const voltaram = rows.filter((r) => r.status === 'pendente');
  for (const contextId of new Set(voltaram.map((r) => r.context_id))) await reordenar(contextId, q);
  return { arquivadas: rows.length - voltaram.length, voltaram: voltaram.length };
}

module.exports = {
  PedidoError,
  listasSexta,
  pedidosDoAluno,
  criarPedido,
  cancelarPedido,
  marcarTocou,
  aoRemover,
  semVersao,
  fecharDia,
  reordenar,
};
