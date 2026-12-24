const { Pool } = require('pg');
const { criarListasQueFaltam } = require('./sexta/periodos');

// Poucas conexões por instância: no Vercel cada instância da função tem o seu pool e segura as conexões
// mesmo parada, e o pooler do Supabase (modo sessão) aceita só 15 clientes no total. Com o padrão do pg
// (10 por instância), poucas instâncias juntas esgotavam o banco e o painel inteiro dava erro 500.
const pool = new Pool({
  max: 3,
  idleTimeoutMillis: 5000,
  connectionString: process.env.POSTGRES_URL,
  ssl: process.env.POSTGRES_URL && process.env.POSTGRES_URL.includes('localhost')
    ? false
    : { rejectUnauthorized: false },
});

let schemaReady = null;

/**
 * Cria as tabelas (se ainda não existirem) e faz o seed dos contextos padrão.
 * Roda automaticamente na primeira query — não precisa de um passo de migração
 * manual separado, o que é importante em ambiente serverless (Vercel).
 */
function ensureSchema() {
  if (!schemaReady) {
    schemaReady = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS contexts (
          id SERIAL PRIMARY KEY,
          nome TEXT NOT NULL,
          hora_inicio TEXT NOT NULL,
          hora_fim TEXT NOT NULL,
          cor TEXT NOT NULL DEFAULT '#E8A33D',
          ordem INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS queue_items (
          id SERIAL PRIMARY KEY,
          context_id INTEGER NOT NULL REFERENCES contexts(id),
          track_id TEXT NOT NULL,
          nome TEXT NOT NULL,
          artista TEXT NOT NULL,
          capa_url TEXT,
          duracao_ms BIGINT,
          status TEXT NOT NULL DEFAULT 'pendente',
          criado_em BIGINT NOT NULL,
          atualizado_em BIGINT NOT NULL,
          matricula TEXT
        );

        CREATE TABLE IF NOT EXISTS suggestion_log (
          id SERIAL PRIMARY KEY,
          token TEXT NOT NULL,
          criado_em BIGINT NOT NULL,
          matricula TEXT
        );

        CREATE TABLE IF NOT EXISTS spotify_auth (
          id INTEGER PRIMARY KEY DEFAULT 1,
          access_token TEXT,
          refresh_token TEXT,
          expires_at BIGINT,
          CONSTRAINT single_row CHECK (id = 1)
        );

        CREATE TABLE IF NOT EXISTS player_state (
          id INTEGER PRIMARY KEY DEFAULT 1,
          owner_id TEXT,
          atualizado_em BIGINT,
          CONSTRAINT player_state_single_row CHECK (id = 1)
        );

        CREATE INDEX IF NOT EXISTS idx_queue_context_status ON queue_items(context_id, status);
        CREATE INDEX IF NOT EXISTS idx_suggestion_log_token ON suggestion_log(token, criado_em);
      `);

      // Migração segura: bancos criados antes desta versão têm a coluna
      // chamada "spotify_track_id" (já que a busca antes era no Spotify).
      // Renomeia automaticamente se ainda não tiver sido renomeada.
      await pool.query(`
        DO $$
        BEGIN
          IF EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_name = 'queue_items' AND column_name = 'spotify_track_id'
          ) AND NOT EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_name = 'queue_items' AND column_name = 'track_id'
          ) THEN
            ALTER TABLE queue_items RENAME COLUMN spotify_track_id TO track_id;
          END IF;
          IF NOT EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_name = 'queue_items' AND column_name = 'matricula'
          ) THEN
            ALTER TABLE queue_items ADD COLUMN matricula TEXT;
          END IF;
          IF NOT EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_name = 'suggestion_log' AND column_name = 'matricula'
          ) THEN
            ALTER TABLE suggestion_log ADD COLUMN matricula TEXT;
          END IF;
        END $$;
      `);

      // Colunas do controle remoto do Player Oficial (todas aditivas e idempotentes):
      //  - player_state: device_id do player oficial + último estado reportado por ele
      //  - contexts.aleatorio: "Tocar Aleatório" agora vale para todas as telas (antes era localStorage)
      //  - queue_items.spotify_uri: cache da URI resolvida (evita buscar no Spotify a cada play)
      // Só altera as tabelas se faltar alguma coluna: ALTER TABLE pega trava na tabela,
      // e em serverless várias instâncias sobem ao mesmo tempo.
      const { rows: jaMigrado } = await pool.query(`
        SELECT table_name, column_name FROM information_schema.columns
        WHERE (table_name = 'player_state' AND column_name = 'volume')
           OR (table_name = 'contexts' AND column_name = 'aleatorio')
           OR (table_name = 'queue_items' AND column_name = 'spotify_uri')
      `);
      if (jaMigrado.length < 3) {
        await pool.query(`
          ALTER TABLE player_state ADD COLUMN IF NOT EXISTS device_id TEXT;
          ALTER TABLE player_state ADD COLUMN IF NOT EXISTS paused BOOLEAN NOT NULL DEFAULT TRUE;
          ALTER TABLE player_state ADD COLUMN IF NOT EXISTS position_ms BIGINT NOT NULL DEFAULT 0;
          ALTER TABLE player_state ADD COLUMN IF NOT EXISTS duration_ms BIGINT NOT NULL DEFAULT 0;
          ALTER TABLE player_state ADD COLUMN IF NOT EXISTS reported_em BIGINT NOT NULL DEFAULT 0;
          ALTER TABLE player_state ADD COLUMN IF NOT EXISTS last_seen_em BIGINT NOT NULL DEFAULT 0;
          ALTER TABLE player_state ADD COLUMN IF NOT EXISTS next_item_id INTEGER;
          ALTER TABLE player_state ADD COLUMN IF NOT EXISTS volume INTEGER NOT NULL DEFAULT 80;
          ALTER TABLE contexts ADD COLUMN IF NOT EXISTS aleatorio BOOLEAN NOT NULL DEFAULT FALSE;
          ALTER TABLE queue_items ADD COLUMN IF NOT EXISTS spotify_uri TEXT;
        `);
      }
      // player_state.deve_tocar: o que a equipe MANDOU (tocar ou pausar). `paused` é só o que o player
      // relata. Os dois diferentes = o som caiu sozinho e o Player Oficial precisa religar.
      const { rows: intencaoMigrada } = await pool.query(
        "SELECT 1 FROM information_schema.columns WHERE table_name = 'player_state' AND column_name = 'deve_tocar'"
      );
      if (intencaoMigrada.length === 0) {
        await pool.query('ALTER TABLE player_state ADD COLUMN IF NOT EXISTS deve_tocar BOOLEAN NOT NULL DEFAULT FALSE');
        await pool.query('UPDATE player_state SET deve_tocar = NOT paused WHERE id = 1');
      }
      await pool.query('INSERT INTO player_state (id) VALUES (1) ON CONFLICT (id) DO NOTHING');

      // Playlists Gymusic (Manhã/Tarde/Noite, montadas pelo perfil do GymFit), aditivo e idempotente:
      //  - contexts.gymusic_periodo: 'manha' | 'tarde' | 'noite' nas três playlists (NULL nas outras listas)
      //  - contexts.gymusic_info: resumo da última curadoria (perfil usado, estilos, quando)
      //  - queue_items.estilo: estilo da curadoria de cada música (NULL = adicionada pela equipe/aluno)
      //  - musicas_excluidas: o que foi apagado com "Excluir todas as músicas" de uma playlist Gymusic
      //    (a linha some da fila, mas a curadoria nunca pode trazê-la de volta)
      const { rows: gymusicMigrado } = await pool.query(`
        SELECT table_name, column_name FROM information_schema.columns
        WHERE (table_name = 'contexts' AND column_name IN ('gymusic_periodo', 'gymusic_info'))
           OR (table_name = 'queue_items' AND column_name = 'estilo')
           OR (table_name = 'musicas_excluidas' AND column_name = 'track_id')
      `);
      if (gymusicMigrado.length < 4) {
        await pool.query(`
          ALTER TABLE contexts ADD COLUMN IF NOT EXISTS gymusic_periodo TEXT;
          ALTER TABLE contexts ADD COLUMN IF NOT EXISTS gymusic_info JSONB;
          ALTER TABLE queue_items ADD COLUMN IF NOT EXISTS estilo TEXT;
          CREATE UNIQUE INDEX IF NOT EXISTS idx_contexts_gymusic_periodo ON contexts(gymusic_periodo);
          CREATE TABLE IF NOT EXISTS musicas_excluidas (
            track_id TEXT PRIMARY KEY,
            nome TEXT NOT NULL,
            artista TEXT NOT NULL,
            excluida_em BIGINT NOT NULL
          );
        `);
      }

      // Renovação semanal das playlists Gymusic: o que saiu de cada playlist e quando
      // (fica 4 semanas sem voltar àquela playlist). Tabela nova, separada da migração acima.
      const { rows: renovadasMigrado } = await pool.query(
        "SELECT 1 FROM information_schema.columns WHERE table_name = 'musicas_renovadas' AND column_name = 'saiu_em'"
      );
      if (renovadasMigrado.length === 0) {
        await pool.query(`
          CREATE TABLE IF NOT EXISTS musicas_renovadas (
            context_id INTEGER NOT NULL,
            track_id TEXT NOT NULL,
            nome TEXT NOT NULL,
            artista TEXT NOT NULL,
            saiu_em BIGINT NOT NULL,
            PRIMARY KEY (context_id, track_id)
          );
        `);
      }

      const { rows } = await pool.query('SELECT COUNT(*) AS n FROM contexts');
      if (Number(rows[0].n) === 0) {
        await pool.query(
          `INSERT INTO contexts (nome, hora_inicio, hora_fim, cor, ordem) VALUES
            ('Manhã leve', '06:00', '09:00', '#2F6F62', 1),
            ('Treino pesado', '09:00', '12:00', '#E8A33D', 2),
            ('Tarde', '12:00', '17:00', '#4A4540', 3),
            ('Treino pesado (noite)', '17:00', '21:00', '#E8A33D', 4),
            ('Alongamento / Funcional', '21:00', '22:30', '#2F6F62', 5)`
        );
        console.log('Contextos padrão criados. Edite os horários no painel quando quiser.');
      }

      // Playlist de Sexta (Manhã/Tarde/Noite): só pedidos dos alunos pelo card "Minha Música" do GymFit.
      //  - contexts.sexta_periodo: 'manha' | 'tarde' | 'noite' nas três listas de sexta (NULL nas outras)
      //  - pedidos_sexta: cada pedido de cada aluno (até 3 aguardando por aluno); vários pedidos da mesma
      //    música no mesmo período apontam para a mesma linha de queue_items (toca uma vez, sai de todos)
      const { rows: sextaMigrado } = await pool.query(`
        SELECT table_name, column_name FROM information_schema.columns
        WHERE (table_name = 'contexts' AND column_name = 'sexta_periodo')
           OR (table_name = 'pedidos_sexta' AND column_name = 'tocou_em')
      `);
      if (sextaMigrado.length < 2) {
        await pool.query(`
          ALTER TABLE contexts ADD COLUMN IF NOT EXISTS sexta_periodo TEXT;
          CREATE UNIQUE INDEX IF NOT EXISTS idx_contexts_sexta_periodo ON contexts(sexta_periodo);
          CREATE TABLE IF NOT EXISTS pedidos_sexta (
            id SERIAL PRIMARY KEY,
            aluno_id TEXT NOT NULL,
            aluno_nome TEXT,
            matricula TEXT,
            periodo TEXT NOT NULL,
            track_id TEXT NOT NULL,
            nome TEXT NOT NULL,
            artista TEXT NOT NULL,
            capa_url TEXT,
            duracao_ms BIGINT,
            queue_item_id INTEGER,
            status TEXT NOT NULL DEFAULT 'aguardando',
            criado_em BIGINT NOT NULL,
            atualizado_em BIGINT NOT NULL,
            tocou_em BIGINT
          );
          CREATE INDEX IF NOT EXISTS idx_pedidos_sexta_aluno ON pedidos_sexta(aluno_id, status);
          CREATE INDEX IF NOT EXISTS idx_pedidos_sexta_item ON pedidos_sexta(queue_item_id, status);
        `);
      }
      // As três listas nascem no fim das listas (a equipe reordena à vontade); não podem ser excluídas.
      await criarListasQueFaltam((text, params) => pool.query(text, params));
    })().catch((err) => {
      // Se a criação do schema falhar (ex.: banco fora do ar no cold start),
      // NÃO guarda a promise rejeitada — senão toda query seguinte falharia
      // até a instância serverless ser reciclada.
      schemaReady = null;
      throw err;
    });
  }
  return schemaReady;
}

/**
 * Executa uma query já garantindo que o schema existe.
 * Uso: const { rows } = await query('SELECT * FROM contexts WHERE id = $1', [id]);
 */
async function query(text, params) {
  await ensureSchema();
  return pool.query(text, params);
}

/**
 * Roda `fn(q)` numa transação, com uma conexão só (q tem a mesma assinatura de query).
 * Desfaz tudo se `fn` lançar.
 */
async function transaction(fn) {
  await ensureSchema();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn((text, params) => client.query(text, params));
    await client.query('COMMIT');
    return out;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // a conexão caiu: o banco já descartou a transação
    }
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { query, pool, ensureSchema, transaction };