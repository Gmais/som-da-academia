require('dotenv').config();
const path = require('path');
const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');

const contextsRouter = require('./routes/contexts');
const searchRouter = require('./routes/search');
const queueRouter = require('./routes/queue');
const qrcodeRouter = require('./routes/qrcode');
const spotifyAuthRouter = require('./routes/spotifyAuth');
const playerRouter = require('./routes/player');
const cronRouter = require('./routes/cron');
const gymusicRouter = require('./routes/gymusic');
const integracaoRouter = require('./routes/integracao');

const app = express();

app.use(cors());
app.use(express.json());
app.use(cookieParser());

// Estado do player/fila muda a cada segundo: nenhuma resposta da API pode ser reaproveitada do cache
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

app.use('/api/contexts', contextsRouter);
app.use('/api/search', searchRouter);
app.use('/api/qrcode', qrcodeRouter);
app.use('/api/spotify', spotifyAuthRouter);
// playerRouter: GET /api/player (estado) + controle remoto (play, next, pause, resume, volume) + posse do Player Oficial
app.use('/api/player', playerRouter);
app.use('/api/cron', cronRouter);
// gymusicRouter: playlists Gymusic Manhã/Tarde/Noite montadas pelo perfil de cada período (GymFit)
app.use('/api/gymusic', gymusicRouter);
// integracaoRouter: card "Minha Música" do GymFit (pedidos da Playlist de Sexta), só com a chave do GymFit
app.use('/api/integracao/sexta', integracaoRouter);
// queueRouter cuida de GET /api/queue, POST /api/queue/suggestions, PATCH /api/queue/:id
// e DELETE /api/queue/context/:contextId (excluir todas as músicas de uma lista)
app.use('/api/queue', queueRouter);

// Servir os arquivos estáticos também localmente (no Vercel, o próprio
// CDN já serve a pasta /public diretamente, sem passar por aqui).
app.get('/staff', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'staff', 'index.html'));
});

app.get('/sugerir', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'sugerir', 'index.html'));
});

app.use(express.static(path.join(__dirname, '..', 'public')));

app.get('/', (req, res) => {
  res.redirect('/staff');
});

// Handler de erro central — qualquer rota que chamar next(err) cai aqui.
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  console.error(err);
  res.status(500).json({ erro: 'Erro interno. Verifique os logs do servidor.' });
});

module.exports = app;
