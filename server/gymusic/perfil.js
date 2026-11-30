/**
 * Perfil de quem treina em cada período, lido do GymFit (rota /integrations/gymusic/perfil,
 * só números agregados). Sem a integração configurada, ou se o GymFit não responder, usa um
 * perfil padrão com o que a academia já sabe do público: 62% mulheres, a maioria acima de 30 anos.
 */
const { FAIXAS } = require('./estilos');

const GYMFIT_API_URL_PADRAO = 'https://gymfit-api-ten.vercel.app';
const DIAS = 60;

const PADRAO = {
  feminino_pct: 62,
  masculino_pct: 38,
  faixas: { ate_20: 4, '21_30': 14, '31_40': 30, '41_50': 30, '51_60': 16, acima_60: 6 },
  mediana: 41,
};

function perfilPadrao(motivo) {
  const periodo = (id) => ({
    periodo: id,
    visitas: 0,
    sexo: { base: 0, feminino_pct: PADRAO.feminino_pct, masculino_pct: PADRAO.masculino_pct },
    idade: { base: 0, mediana: PADRAO.mediana, faixas: FAIXAS.map((f) => ({ faixa: f, pct: PADRAO.faixas[f] })) },
  });
  return { fonte: 'padrao', motivo, dias: null, periodos: ['manha', 'tarde', 'noite'].map(periodo) };
}

/**
 * Busca o perfil no GymFit. Nunca lança erro: na falha devolve o perfil padrão com o motivo.
 * `fetchImpl` existe para testes.
 */
async function buscarPerfil({ fetchImpl = fetch } = {}) {
  const key = process.env.GYMFIT_API_KEY;
  const base = (process.env.GYMFIT_API_URL || GYMFIT_API_URL_PADRAO).replace(/\/$/, '');
  if (!key) return perfilPadrao('Integração com o GymFit não configurada (GYMFIT_API_KEY).');
  try {
    const res = await fetchImpl(`${base}/integrations/gymusic/perfil?dias=${DIAS}`, {
      headers: { authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return perfilPadrao(`O GymFit respondeu HTTP ${res.status}.`);
    const data = await res.json();
    if (!data || !Array.isArray(data.periodos)) return perfilPadrao('Resposta do GymFit em formato inesperado.');
    return { fonte: 'gymfit', motivo: null, dias: data.dias, periodos: data.periodos };
  } catch (err) {
    return perfilPadrao(`Não foi possível falar com o GymFit: ${err.message}`);
  }
}

/**
 * Sexo e faixas de um período, prontos para os pesos. Período sem dado no cadastro
 * (base 0) usa o padrão naquela parte, para nunca montar a playlist "às cegas".
 */
function publicoDoPeriodo(perfil, periodoId) {
  const p = (perfil.periodos || []).find((x) => x.periodo === periodoId) || {};
  const sexo = p.sexo && p.sexo.base > 0 ? p.sexo : { feminino_pct: PADRAO.feminino_pct, masculino_pct: PADRAO.masculino_pct };
  const temIdade = p.idade && p.idade.base > 0 && Array.isArray(p.idade.faixas);
  const faixas = FAIXAS.map((f) => {
    if (!temIdade) return PADRAO.faixas[f];
    const achada = p.idade.faixas.find((x) => x.faixa === f);
    return achada ? Number(achada.pct) || 0 : 0;
  });
  const fem = Number(sexo.feminino_pct) || 0;
  const masc = Number(sexo.masculino_pct) || 0;
  const somaSexo = fem + masc || 1;
  return {
    feminino: fem / somaSexo,
    masculino: masc / somaSexo,
    faixas: faixas.map((v) => v / (faixas.reduce((s, x) => s + x, 0) || 1)),
    visitas: p.visitas || 0,
    feminino_pct: Math.round(fem * 10) / 10,
    mediana: temIdade ? p.idade.mediana : PADRAO.mediana,
    dadosReais: perfil.fonte === 'gymfit' && Boolean(p.sexo && p.sexo.base > 0 && temIdade),
  };
}

module.exports = { buscarPerfil, publicoDoPeriodo, perfilPadrao, PADRAO };
