const express = require('express');
const { query } = require('../db');
const { curar, renovar } = require('../gymusic/curadoria');
const sexta = require('../sexta/pedidos');

const router = express.Router();

// GET /api/cron/reset-diario
// Chamado pelo Vercel Cron às 23:59 (BRT) todo dia.
// Vercel Cron Jobs sempre disparam via HTTP GET, por isso a rota precisa ser GET.
// Volta as músicas 'tocada' (e a que estava 'tocando') para 'pendente', zerando o histórico do dia.
// Músicas 'removida' NÃO voltam: excluir uma música é para sempre, não só por hoje.
router.get('/reset-diario', async (req, res, next) => {
  try {
    const secret = process.env.CRON_SECRET;
    const authHeader = req.headers.authorization;
    if (secret && authHeader !== `Bearer ${secret}`) {
      return res.status(401).json({ erro: 'Não autorizado.' });
    }

    // As Playlists de Sexta ficam fora: o que tocou nelas é arquivado (o pedido do aluno já foi atendido)
    const { rowCount } = await query(
      `UPDATE queue_items SET status = 'pendente', atualizado_em = $1
        WHERE status IN ('tocada', 'tocando')
          AND context_id NOT IN (SELECT id FROM contexts WHERE sexta_periodo IS NOT NULL)`,
      [Date.now()]
    );
    const sextaDia = await sexta.fecharDia();

    // A "próxima" guardada no modo aleatório pode ter sido um item que acabou de voltar para a fila
    await query('UPDATE player_state SET next_item_id = NULL WHERE id = 1');

    console.log(`[reset-diario] ${rowCount} músicas voltaram para a fila (pendente).`);
    console.log('[reset-diario] playlists de sexta:', JSON.stringify(sextaDia));

    // Depois do reset: as playlists Gymusic leem o perfil atualizado no GymFit e completam o que falta
    // (músicas excluídas no dia, perfil que mudou). Uma falha aqui não desfaz o reset.
    let gymusic = null;
    try {
      gymusic = await curar({ limiteMs: 45000 });
      console.log('[reset-diario] playlists Gymusic:', JSON.stringify(gymusic));
    } catch (err) {
      console.error('[reset-diario] curadoria Gymusic falhou:', err);
      gymusic = { erro: err.message };
    }

    res.json({ ok: true, resetadas: rowCount, sexta: sextaDia, gymusic });
  } catch (err) {
    next(err);
  }
});

// GET /api/cron/gymusic-renovacao
// Chamado pelo Vercel Cron toda segunda às 03:30 (BRT): troca 30% das músicas de cada playlist
// Gymusic por músicas novas, pelo perfil atual (ver renovar() em gymusic/curadoria.js).
router.get('/gymusic-renovacao', async (req, res, next) => {
  try {
    const secret = process.env.CRON_SECRET;
    if (secret && req.headers.authorization !== `Bearer ${secret}`) {
      return res.status(401).json({ erro: 'Não autorizado.' });
    }
    const resultado = await renovar({ limiteMs: 50000 });
    console.log('[gymusic-renovacao]', JSON.stringify(resultado));
    res.json({ ok: true, ...resultado });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
