/**
 * Playlist de Sexta: três listas (Manhã, Tarde e Noite) que só recebem os pedidos dos alunos
 * (card "Minha Música" do GymFit). Os períodos têm os mesmos horários das playlists Gymusic.
 * Sem dependência do banco: db.js usa este arquivo para criar as listas.
 */
const { PERIODOS, horaLocal } = require('../gymusic/periodos');

const FUSO = 'America/Sao_Paulo';

const CORES = { manha: '#D9480F', tarde: '#C2255C', noite: '#5F3DC4' };
const ROTULO = { manha: 'Manhã', tarde: 'Tarde', noite: 'Noite' };

const PLAYLISTS_SEXTA = PERIODOS.map((p) => ({
  id: p.id,
  nome: `Playlist de Sexta ${ROTULO[p.id]}`,
  rotulo: ROTULO[p.id],
  inicio: p.inicio,
  fim: p.fim,
  cor: CORES[p.id],
}));

/** Hora em que o período acaba (o período vai até hh:59 da hora anterior). */
const FIM_HORA = { manha: 12, tarde: 18, noite: 24 };

const LIMITE_POR_ALUNO = 3;

/** Dia da semana em Brasília/Guarapuava: 0 = domingo ... 5 = sexta. */
function diaDaSemana(date = new Date()) {
  const d = new Intl.DateTimeFormat('en-US', { timeZone: FUSO, weekday: 'short' }).format(date);
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(d);
}

function ehSexta(date = new Date()) {
  return diaDaSemana(date) === 5;
}

/** 'YYYY-MM-DD' do dia em Brasília. */
function diaLocal(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: FUSO, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

/**
 * A sexta em que um pedido para `periodo` deve tocar: hoje, se hoje é sexta e o período ainda
 * não acabou; senão a próxima sexta. Devolve 'YYYY-MM-DD' (dia de Brasília).
 */
function sextaDoPedido(periodo, now = new Date()) {
  const dia = diaDaSemana(now);
  let faltam = (5 - dia + 7) % 7;
  if (faltam === 0 && horaLocal(now) >= FIM_HORA[periodo]) faltam = 7;
  // meio-dia de hoje em Brasília + N dias: longe da virada do dia, sem problema de horário de verão
  const [y, m, d] = diaLocal(now).split('-').map(Number);
  const alvo = new Date(Date.UTC(y, m - 1, d + faltam, 15, 0, 0));
  return diaLocal(alvo);
}

/**
 * Cria as listas de sexta que ainda não existem, no fim das listas (a equipe reordena à vontade).
 * `q` tem a assinatura de pool.query: db.js chama na criação do schema, sem depender de query().
 */
async function criarListasQueFaltam(q) {
  const { rows } = await q('SELECT sexta_periodo FROM contexts WHERE sexta_periodo IS NOT NULL');
  for (const [i, p] of PLAYLISTS_SEXTA.entries()) {
    if (rows.some((r) => r.sexta_periodo === p.id)) continue;
    await q(
      `INSERT INTO contexts (nome, hora_inicio, hora_fim, cor, ordem, aleatorio, sexta_periodo)
       SELECT $1, $2, $3, $4, COALESCE(MAX(ordem), 0) + 1 + $5, FALSE, $6 FROM contexts
       ON CONFLICT (sexta_periodo) DO NOTHING`,
      [p.nome, p.inicio, p.fim, p.cor, i, p.id]
    );
  }
}

module.exports = {
  PLAYLISTS_SEXTA,
  ROTULO,
  FIM_HORA,
  LIMITE_POR_ALUNO,
  ehSexta,
  diaDaSemana,
  diaLocal,
  sextaDoPedido,
  criarListasQueFaltam,
};
