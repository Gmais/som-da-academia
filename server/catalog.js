const { sleep } = require('./util');

/**
 * Busca músicas na API pública do Deezer. Não precisa de chave, app cadastrado,
 * OAuth nem conta Premium — é um endpoint público de catálogo.
 * Documentação: https://developers.deezer.com/api/search
 *
 * O Deezer limita ~50 requisições a cada 5 segundos e, ao estourar, responde
 * HTTP 200 com { error: { code: 4 } } — por isso o erro é lido do corpo e tentado de novo.
 */
async function fetchDeezer(url, tentativas = 3) {
  for (let i = 0; i < tentativas; i++) {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Falha na busca do Deezer: ${res.status} ${text}`);
    }

    const data = await res.json();
    if (data && data.error) {
      const quota = data.error.code === 4;
      if (quota && i < tentativas - 1) {
        await sleep(1200 * (i + 1));
        continue;
      }
      throw new Error(`Deezer: ${data.error.message || 'erro desconhecido'}`);
    }
    return data;
  }
  throw new Error('Deezer indisponível.');
}

async function searchTracks(query, limit = 12) {
  const url = new URL('https://api.deezer.com/search');
  url.searchParams.set('q', query);
  url.searchParams.set('limit', String(Math.min(limit, 25)));

  const data = await fetchDeezer(url);
  const items = data.data || [];

  return items
    .filter((t) => !t.explicit_lyrics) // guardrail: nunca mostra conteúdo explícito pro aluno
    .map((t) => ({
      trackId: String(t.id),
      nome: t.title,
      artista: t.artist?.name || 'Artista desconhecido',
      capaUrl: t.album?.cover_medium || t.album?.cover || null,
      duracaoMs: (t.duration || 0) * 1000, // Deezer retorna duração em segundos
    }));
}

// ---------- Curadoria (playlists Gymusic) ----------

/** minúsculas, sem acento e sem pontuação: "Zé Neto & Cristiano" -> "ze neto cristiano" */
function normalizar(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// Versões que não servem para tocar na academia
const VERSAO_RUIM = /karaok|instrumental|cover|tribute|tributo|8 ?bit|lullaby|ninar|acapella|a cappella|playback|originally performed|made famous|in the style|acoustic|ac[uú]stic|unplugged|slowed|sped up|speed up|nightcore|mashup|piano version|live from|studio recording|\(live\b/i;

function trackUtil(t) {
  return (
    t &&
    !t.explicit_lyrics && // guardrail: nada explícito
    t.readable !== false &&
    t.duration >= 120 && t.duration <= 420 && // 2 a 7 minutos
    !VERSAO_RUIM.test(`${t.title} ${(t.album && t.album.title) || ''}`)
  );
}

function mapTrack(t) {
  return {
    trackId: String(t.id),
    nome: t.title,
    artista: t.artist?.name || 'Artista desconhecido',
    capaUrl: t.album?.cover_medium || t.album?.cover || null,
    duracaoMs: (t.duration || 0) * 1000,
  };
}

/** O artista do resultado é o artista pedido? (aceita "feat." e duplas escritas de outro jeito) */
function mesmoArtista(pedido, achado) {
  const a = normalizar(pedido);
  const b = normalizar(achado);
  if (!a || !b) return false;
  if (a === b || b.includes(a) || a.includes(b)) return true;
  const primeiro = a.split(' ')[0];
  return primeiro.length >= 4 && b.split(' ').includes(primeiro);
}

/**
 * Procura uma música específica ("Artista", "Título") e devolve a melhor versão
 * (não explícita, do artista certo, a mais popular), ou null.
 */
async function findTrack(artista, titulo) {
  const url = new URL('https://api.deezer.com/search');
  url.searchParams.set('q', `artist:"${artista}" track:"${titulo}"`);
  url.searchParams.set('limit', '15');
  let data = await fetchDeezer(url);
  let itens = (data.data || []).filter((t) => trackUtil(t) && mesmoArtista(artista, t.artist && t.artist.name));
  if (!itens.length) {
    // a busca avançada falha com títulos escritos de outro jeito: tenta a busca simples
    url.searchParams.set('q', `${artista} ${titulo}`);
    data = await fetchDeezer(url);
    const tituloN = normalizar(titulo).split(' ').slice(0, 3).join(' ');
    itens = (data.data || []).filter(
      (t) => trackUtil(t) && mesmoArtista(artista, t.artist && t.artist.name) && normalizar(t.title).includes(tituloN)
    );
  }
  if (!itens.length) return null;
  itens.sort((x, y) => (y.rank || 0) - (x.rank || 0));
  return mapTrack(itens[0]);
}

/** As músicas mais tocadas de um artista (não explícitas), da mais popular para a menos. */
async function artistTopTracks(artista, limit = 15) {
  const busca = new URL('https://api.deezer.com/search/artist');
  busca.searchParams.set('q', artista);
  busca.searchParams.set('limit', '5');
  const achados = (await fetchDeezer(busca)).data || [];
  const alvo = achados.find((a) => normalizar(a.name) === normalizar(artista)) || achados.find((a) => mesmoArtista(artista, a.name));
  if (!alvo) return [];
  const top = new URL(`https://api.deezer.com/artist/${alvo.id}/top`);
  top.searchParams.set('limit', String(limit));
  // só as músicas do próprio artista: o "top" do Deezer traz participações em que ele é o convidado
  // (faixas de outro artista que só citam o nome), que não são do estilo que se quer
  const itens = ((await fetchDeezer(top)).data || []).filter((t) => trackUtil(t) && mesmoArtista(artista, t.artist && t.artist.name));
  return itens.map(mapTrack);
}

/**
 * Uma música pelo ID do Deezer, com os mesmos cuidados da busca do aluno (nada explícito,
 * nada fora do ar). Devolve null se não existir ou não servir.
 */
async function getTrack(trackId) {
  if (!/^\d{1,15}$/.test(String(trackId))) return null;
  let data;
  try {
    data = await fetchDeezer(new URL(`https://api.deezer.com/track/${trackId}`));
  } catch (err) {
    if (/no data/i.test(err.message)) return null; // ID que o Deezer não conhece
    throw err;
  }
  if (!data || !data.id) return null;
  if (data.explicit_lyrics || data.readable === false) return null;
  return mapTrack(data);
}

module.exports = { searchTracks, findTrack, artistTopTracks, getTrack, normalizar };
