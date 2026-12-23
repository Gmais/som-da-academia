const crypto = require('crypto');
const express = require('express');
const sexta = require('../sexta/pedidos');
const { searchTracks } = require('../catalog');

// Integração com o GymFit: o card "Minha Música" do portal do aluno pede músicas para a
// Playlist de Sexta. O GymFit identifica o aluno (login do portal) e chama estas rotas pelo
// servidor dele, com a chave compartilhada: "Authorization: Bearer <GYMFIT_API_KEY>"
// (no GymFit, a mesma chave se chama GYMUSIC_API_KEY). Sem a variável, as rotas ficam fechadas (503).
const router = express.Router();

router.use((req, res, next) => {
  const chave = process.env.GYMFIT_API_KEY;
  if (!chave) return res.status(503).json({ erro: 'Integração com o GymFit não configurada (GYMFIT_API_KEY).' });
  const dada = Buffer.from((req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
  const certa = Buffer.from(chave);
  if (dada.length !== certa.length || !crypto.timingSafeEqual(dada, certa)) {
    return res.status(401).json({ erro: 'Não autorizado.' });
  }
  next();
});

const alunoValido = (v) => typeof v === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(v);
const texto = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

function responderErro(res, next, err) {
  if (err instanceof sexta.PedidoError) return res.status(err.status).json({ erro: err.message });
  return next(err);
}

// GET /api/integracao/sexta/pedidos?aluno=<id> -> pedidos esperando, últimos que saíram, períodos e limite
router.get('/pedidos', async (req, res, next) => {
  try {
    if (!alunoValido(req.query.aluno)) return res.status(400).json({ erro: 'Aluno inválido.' });
    res.json(await sexta.pedidosDoAluno(req.query.aluno));
  } catch (err) {
    responderErro(res, next, err);
  }
});

// POST /api/integracao/sexta/pedidos  body { alunoId, alunoNome?, matricula?, periodo, trackId }
router.post('/pedidos', async (req, res, next) => {
  try {
    const b = req.body || {};
    if (!alunoValido(b.alunoId)) return res.status(400).json({ erro: 'Aluno inválido.' });
    if (!b.trackId) return res.status(400).json({ erro: 'Escolha uma música.' });
    const pedido = await sexta.criarPedido({
      alunoId: b.alunoId,
      alunoNome: texto(b.alunoNome, 120),
      matricula: texto(b.matricula === undefined || b.matricula === null ? null : String(b.matricula), 20),
      periodo: b.periodo,
      trackId: String(b.trackId),
    });
    res.status(201).json(pedido);
  } catch (err) {
    responderErro(res, next, err);
  }
});

// DELETE /api/integracao/sexta/pedidos/:id?aluno=<id> -> o aluno cancela um pedido dele
router.delete('/pedidos/:id', async (req, res, next) => {
  try {
    if (!alunoValido(req.query.aluno)) return res.status(400).json({ erro: 'Aluno inválido.' });
    res.json(await sexta.cancelarPedido(req.query.aluno, req.params.id));
  } catch (err) {
    responderErro(res, next, err);
  }
});

// GET /api/integracao/sexta/busca?q= -> a mesma busca da página do aluno (nada explícito)
router.get('/busca', async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
  if (q.length < 2) return res.json({ resultados: [] });
  try {
    res.json({ resultados: await searchTracks(q) });
  } catch (err) {
    console.error(err);
    res.status(502).json({ erro: 'Não foi possível buscar músicas agora.' });
  }
});

module.exports = router;
