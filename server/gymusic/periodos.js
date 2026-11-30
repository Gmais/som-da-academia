/**
 * Os três períodos das playlists Gymusic. Os horários são os mesmos que o GymFit usa para
 * calcular o perfil de cada período (rota /integrations/gymusic/perfil).
 */
const PERIODOS = [
  { id: 'manha', nome: 'Playlist Gymusic Manhã', inicio: '00:00', fim: '11:59', cor: '#E8A33D' },
  { id: 'tarde', nome: 'Playlist Gymusic Tarde', inicio: '12:00', fim: '17:59', cor: '#2F6F62' },
  { id: 'noite', nome: 'Playlist Gymusic Noite', inicio: '18:00', fim: '23:59', cor: '#7C3AED' },
];

const FUSO = 'America/Sao_Paulo';

/** Hora (0-23) em Brasília/Guarapuava, independente do fuso do servidor. */
function horaLocal(date = new Date()) {
  const h = new Intl.DateTimeFormat('en-US', { timeZone: FUSO, hour: 'numeric', hourCycle: 'h23' }).format(date);
  return Number(h) % 24;
}

/** 'manha' | 'tarde' | 'noite' para o instante dado. */
function periodoAgora(date = new Date()) {
  const h = horaLocal(date);
  if (h < 12) return 'manha';
  if (h < 18) return 'tarde';
  return 'noite';
}

module.exports = { PERIODOS, periodoAgora, horaLocal };
