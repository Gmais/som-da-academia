const express = require('express');
const { query } = require('../db');
const { curar, remontar, garantirPlaylists } = require('../gymusic/curadoria');
const { PERIODOS, periodoAgora } = require('../gymusic/periodos');

const router = express.Router();

// GET /api/gymusic -> as três playlists Gymusic, o resumo da última curadoria e o período de agora
router.get('/', async (req, res, next) => {
  try {
    await garantirPlaylists();
    const { rows } = await query('SELECT id, nome, gymusic_periodo, gymusic_info FROM contexts WHERE gymusic_periodo IS NOT NULL');
    res.json({
      periodoAgora: periodoAgora(),
      playlists: PERIODOS.map((p) => {
        const c = rows.find((r) => r.gymusic_periodo === p.id);
        return { periodo: p.id, inicio: p.inicio, fim: p.fim, contextId: c ? c.id : null, nome: c ? c.nome : p.nome, info: c ? c.gymusic_info : null };
      }),
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/gymusic/atualizar  body { periodo?: 'manha'|'tarde'|'noite' }
// Lê o perfil no GymFit e completa a(s) playlist(s). Sem período: as três, até onde o tempo der.
router.post('/atualizar', async (req, res, next) => {
  try {
    const periodo = req.body && req.body.periodo;
    if (periodo && !PERIODOS.some((p) => p.id === periodo)) {
      return res.status(400).json({ erro: 'Período inválido (use manha, tarde ou noite).' });
    }
    const resultado = await curar({ periodos: periodo ? [periodo] : undefined, limiteMs: 50000 });
    res.json({ ok: true, ...resultado });
  } catch (err) {
    next(err);
  }
});

// POST /api/gymusic/remontar  body { periodo: 'manha'|'tarde'|'noite' }
// Remonta a playlist do zero pelo perfil atual (ver remontar() em gymusic/curadoria.js).
router.post('/remontar', async (req, res, next) => {
  try {
    const periodo = req.body && req.body.periodo;
    if (!PERIODOS.some((p) => p.id === periodo)) {
      return res.status(400).json({ erro: 'Informe o período: manha, tarde ou noite.' });
    }
    res.json({ ok: true, ...(await remontar(periodo)) });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
