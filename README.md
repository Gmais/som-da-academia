# Som da Academia 🎚️

Sistema com dois lados:

- **Painel do staff** (`/staff`) — visualizado num tablet/PC fixo na recepção. Mostra o contexto (bloco de horário) ativo agora, a fila de sugestões dos alunos pra esse contexto, e permite marcar músicas como "tocando" / "tocada" / "remover".
- **Página do aluno** (`/sugerir`) — acessada via QR code pelo celular do aluno. Ele busca uma música no catálogo do Spotify e sugere. Ela entra direto na fila do contexto que está ativo *naquele momento* — o aluno não escolhe o contexto, o sistema decide com base no horário (fuso de Guarapuava, fixo no código), então não tem como sugerir errado.

## O que já está pronto

- Backend em Node.js + Express, banco **Postgres** (schema criado automaticamente na primeira requisição — não precisa rodar migração manual).
- 5 contextos pré-cadastrados (Manhã leve, Treino pesado, Tarde, Treino pesado/noite, Alongamento) — edite os horários deles direto no painel.
- Busca de músicas via Spotify Web API (Client Credentials Flow — **não precisa de conta Premium**, só de um app gratuito no Spotify Developer Dashboard).
- Guardrails automáticos, sem precisar de moderação manual:
  - **Sem conteúdo explícito** — músicas marcadas como "explicit" pelo Spotify nunca aparecem na busca do aluno.
  - **Anti-repetição** — a mesma música não pode ser sugerida de novo no mesmo contexto por 2 horas.
  - **Limite por aluno** — no máximo 3 sugestões por dispositivo a cada 30 minutos (identificado por um cookie, sem precisar de login).
  - **Contexto automático, com fuso horário fixo** — calcula o horário de Guarapuava explicitamente (`America/Sao_Paulo`), então funciona certo independente de onde o servidor estiver hospedado.
- Geração de QR code pra imprimir/exibir perto da recepção.
- Pronto pra rodar tanto localmente (PC da recepção) quanto como função serverless no Vercel — é o mesmo código nos dois casos.

## Player Oficial e controle remoto

O som é tocado pelo Spotify da academia (conta **Premium** conectada em "Conectar Spotify"). Várias telas do painel podem estar abertas ao mesmo tempo (recepção, sala de treino, celular do professor), mas **só uma toca**: a que estiver com a chave **Player Oficial** ligada (no topo do painel).

- **Painel**: no topo fica o player (música tocando, progresso, a próxima e o volume). Embaixo, à esquerda, as listas (Playlists Gymusic, Pedidos de Alunos e as listas da equipe; a que está tocando tem o indicador animado); no meio, a lista aberta; à direita, "Adicionar músicas" (buscar ou colar uma lista) e o QR code dos alunos. No celular aparece uma coisa de cada vez: as listas e, ao abrir uma, a lista com o botão "Todas as listas" para voltar. Avisos (Spotify desconectado, nenhuma tela tocando, Player Oficial offline) aparecem numa faixa abaixo do player, com o botão que resolve.

- Ligar o Player Oficial numa tela desliga automaticamente nas outras. Se a música estava tocando, ela **continua** na nova tela, de onde parou.
- **Qualquer tela** (oficial ou não) controla o som: tocar uma música, pausar/continuar, pular, ajustar o volume, excluir a música (ou a próxima), trocar de lista, ligar o modo aleatório. O servidor guarda o dispositivo do Player Oficial e comanda o Spotify direto, então não depende de qual aba está aberta.
- O **player no topo** (em todas as telas, em qualquer lista aberta) mostra a música tocando, o progresso e a **próxima** — no modo aleatório a "próxima" mostrada é exatamente a que vai tocar.
- **Auto-DJ**: quando a música está para acabar, o Player Oficial passa para a próxima da lista (aleatória ou na ordem). Por padrão a troca acontece nos **últimos 5 segundos** para não ter silêncio entre as músicas (`ANTECIPAR_FIM_MS` no topo de `public/staff/staff.js`; `0` toca até o último segundo). A última música da lista sempre toca até o fim.
- Se a tela oficial for fechada, as outras mostram "Player Oficial offline" e o aviso explica o que fazer.
- À meia-noite (23:59, horário de Brasília) um cron devolve à fila as músicas já tocadas (`/api/cron/reset-diario`). Músicas **excluídas** (lixeira da música ou do player, "✕" da próxima, ou "Excluir todas as músicas") não voltam: excluir é para sempre. Logo depois de excluir uma música aparece **Desfazer** no rodapé por alguns segundos (nas Playlists de Sexta o painel pede confirmação antes, sem Desfazer, porque o pedido do aluno já sai como "removida pela equipe"). Defina `CRON_SECRET` para que só o Vercel Cron consiga disparar.
- "Excluir todas as músicas" (no menu **⋯** de cada lista, com confirmação) apaga de uma vez todas as músicas daquela lista; se a que está tocando for dela, o som para. No mesmo menu ficam renomear e mudar a cor e, nas listas da equipe, mover e excluir a lista.

## Playlists Gymusic (Manhã, Tarde e Noite)

Três listas fixas, **Playlist Gymusic Manhã** (00:00–11:59), **Tarde** (12:00–17:59) e **Noite** (18:00–23:59), montadas pelo perfil de quem treina em cada período.

- **Perfil**: vem do GymFit (`GET /integrations/gymusic/perfil`, só números agregados dos últimos 60 dias: % de mulheres e homens e faixas de idade de quem passou na catraca em cada período). Sem a integração, ou com o GymFit fora do ar, usa o perfil padrão da academia (62% mulheres, a maioria acima de 30 anos) e o painel avisa.
- **Curadoria** (`server/gymusic/`): o catálogo `estilos.js` tem 8 estilos (pop atual, pop/dance anos 2000, flashback 70-90, axé e pop nacional dançante, clássicos brasileiros, eletrônica, rock, hip-hop/energia; sertanejo e pagode romântico ficaram de fora por serem lentos demais para treino), cada um com 55 a 120 músicas animadas escolhidas a dedo e uma afinidade por faixa etária, sexo e período. O perfil decide a parte de cada estilo nas 120 músicas da playlist. Cada música é procurada no Deezer (nada explícito, karaokê, cover ou acústica). Só eletrônica e hip-hop completam com as "mais tocadas" dos mesmos artistas quando as escolhidas acabam; nos demais estilos, as mais tocadas são quase sempre baladas, então a playlist prefere ficar com menos músicas a ter as erradas (o painel mostra "incompleta"). Para tirar um estilo, é só removê-lo de `estilos.js`: a curadoria retira da playlist o que tinha colocado dele.
- **Gestão**: todo dia, junto com o reset das 23:59, o perfil é relido e cada playlist é **completada** até 120 músicas. Nada é apagado: as músicas que a equipe adicionou ficam. Música excluída de uma playlist Gymusic (✕, "Remover" ou "Excluir todas as músicas") nunca mais entra em nenhuma das três. Para mexer na hora, há o botão **Atualizar pelo perfil** dentro de cada playlist (até 1 minuto).
- **Renovação semanal**: toda segunda às 03:30 (cron `/api/cron/gymusic-renovacao`), 30% das músicas que a curadoria colocou em cada playlist saem e entram outras pelo perfil atual. Saem primeiro as dos estilos que passaram da conta (o público mudou), depois as demais por sorteio; a música tocando, as da equipe/alunos e as excluídas não entram na troca. Quem sai fica 4 semanas sem voltar àquela playlist (tabela `musicas_renovadas`) e depois pode voltar: renovação não é exclusão.
- **Troca de período**: tocando uma playlist Gymusic, quando o período muda (12:00 e 18:00) o Auto-DJ passa para a playlist do novo período (se ela tiver música na fila). As outras listas nunca trocam sozinhas.
- As três podem ser renomeadas, mas não excluídas (são mantidas pelo sistema).
- Variáveis: `GYMFIT_API_KEY` (a mesma `GYMUSIC_API_KEY` do GymFit) e, opcional, `GYMFIT_API_URL` (padrão `https://gymfit-api-ten.vercel.app`).

## Playlist de Sexta (pedidos dos alunos pelo GymFit)

Toda sexta-feira toca só música pedida pelos alunos. O aluno pede pelo card **Minha Música** do portal do GymFit: até **3 músicas esperando ao mesmo tempo**, e para cada uma ele escolhe o período (Manhã, Tarde ou Noite). Cada pedido entra na lista **Playlist de Sexta Manhã**, **Tarde** ou **Noite** (os horários são os mesmos das playlists Gymusic). As três listas são criadas sozinhas, podem ser renomeadas e não podem ser excluídas.

- **Na sexta**, tocando uma playlist Gymusic ou de Sexta, o Auto-DJ passa para a Playlist de Sexta do período de agora (e troca às 12:00 e às 18:00). Se a lista do período não tem nenhum pedido, toca a playlist Gymusic do período. Se os pedidos do período acabam, repete os que já tocaram naquele dia, do que tocou há mais tempo para o mais recente. Nos outros dias as listas de sexta não tocam sozinhas.
- **Tocou, saiu**: quando a música começa a tocar numa sexta, o pedido sai da fila do aluno (no card aparece "tocou") e ele pode pedir outra. Pular também conta. Tocar a lista de sexta em outro dia não tira o pedido.
- **Ordem**: ordem de chegada, intercalando alunos (o 2º pedido de alguém só toca depois do 1º pedido de todo mundo). Dois alunos pedindo a mesma música no mesmo período = uma música na lista, e ela sai do pedido dos dois.
- **Pedido que não tocou** (lista grande demais): continua para a próxima sexta, sem o aluno fazer nada. Pedido feito na sexta para um período que ainda não acabou entra na fila do mesmo dia.
- **A equipe tirou a música** (✕, "Remover", "Excluir todas as músicas"): o pedido sai como "removida pela equipe" e a música não pode mais ser pedida para a Playlist de Sexta.
- **Só entra o que pode tocar**: nada explícito (o Deezer confere pelo ID) e só o que existe no Spotify da academia (se o Spotify não responder na hora, aceita e confere ao tocar; sem versão na hora de tocar, o pedido sai como "indisponível").
- **Reset das 23:59**: as listas de sexta ficam fora do reset geral. O que tocou é arquivado (some da lista, o pedido já foi atendido); o que ainda tem pedido esperando volta para a fila.
- **Integração** (`/api/integracao/sexta`, só com `Authorization: Bearer <GYMFIT_API_KEY>`): `GET /pedidos?aluno=<id>` (pedidos esperando com a posição na fila, os últimos que saíram, os períodos e o limite), `POST /pedidos` (`{ alunoId, alunoNome, matricula, periodo, trackId }`), `DELETE /pedidos/:id?aluno=<id>` (o aluno cancela) e `GET /busca?q=` (a mesma busca da página do aluno). O GymFit chama pelo servidor dele (variáveis `GYMUSIC_URL` e `GYMUSIC_API_KEY` lá).

## Estrutura do projeto

```
api/
  index.js          ponto de entrada da função serverless do Vercel (exporta o app Express)
server/
  app.js            configuração do Express (rotas, middlewares) — sem chamar listen
  index.js          launcher local: importa app.js e chama listen (uso: npm start)
  db.js             pool de conexão Postgres + criação/migração automática do schema
  contextHelper.js  a lista fixa "Pedidos de Alunos" (recebe as sugestões do QR code)
  catalog.js        busca de músicas (Deezer, sem conteúdo explícito)
  spotifyAuth.js    login OAuth do Spotify, tokens, busca da música no Spotify, chamadas à Web API
  player.js         núcleo do Player Oficial: quem toca, tocar/pular/pausar/volume, próxima música
  util.js           helpers (concorrência limitada)
  gymusic/          playlists Gymusic: períodos, perfil (GymFit), catálogo de estilos e curadoria
  sexta/            Playlist de Sexta: períodos e pedidos dos alunos (limite, ordem, tocou/removida)
  routes/
    contexts.js     listar/criar/editar/excluir/reordenar listas, modo aleatório
    queue.js        listar fila, criar sugestão (com guardrails), staff atualiza status
    player.js       /api/player: estado, controle remoto e posse do Player Oficial
    spotifyAuth.js  conectar conta, token do SDK, criar playlist, importação em massa
    cron.js         reset diário da fila (e curadoria das playlists Gymusic)
    gymusic.js      /api/gymusic: estado das playlists Gymusic e "Atualizar pelo perfil"
    integracao.js   /api/integracao/sexta: pedidos da Playlist de Sexta (card "Minha Música" do GymFit)
    search.js       proxy de busca pro frontend do aluno
    qrcode.js       gera o QR code em SVG
public/
  staff/            painel do staff (HTML/CSS/JS puro, sem build) — servido como estático no Vercel
  sugerir/          página do aluno
  shared/           tokens de design (cores, tipografia) compartilhados
vercel.json         rotas: /api/* -> função serverless, /staff e /sugerir -> HTML
```

## Como rodar localmente

### 1. Instalar dependências

```bash
npm install
```

### 2. Criar o banco Postgres

Mais fácil: crie o projeto no Vercel primeiro (próxima seção) e adicione um banco "Vercel Postgres" na aba **Storage** — o Vercel te dá uma `POSTGRES_URL` que funciona tanto em produção quanto localmente (é o mesmo banco, então dá pra testar contra dados reais). Copie esse valor.

### 3. Criar um app no Spotify (gratuito, sem Premium)

1. Acesse https://developer.spotify.com/dashboard e faça login.
2. "Create app" → nome e descrição livres → Redirect URI pode ser `http://localhost:3000`.
3. Copie o **Client ID** e o **Client Secret**.

### 4. Configurar variáveis de ambiente

```bash
cp .env.example .env
```

Edite o `.env` com `POSTGRES_URL`, `SPOTIFY_CLIENT_ID` e `SPOTIFY_CLIENT_SECRET`.

### 5. Rodar

```bash
npm start
```

Acesse `http://localhost:3000/staff` e `http://localhost:3000/sugerir`.

## Como publicar no GitHub

Você já usa Git no dia a dia, então só os comandos:

```bash
cd som-da-academia
git init
git add .
git commit -m "Primeira versão do Som da Academia"
```

Crie um repositório vazio em https://github.com/new (sem README, sem .gitignore — já tem um aqui), depois:

```bash
git remote add origin https://github.com/SEU_USUARIO/som-da-academia.git
git branch -M main
git push -u origin main
```

## Como publicar no Vercel

1. Em https://vercel.com/new, importe o repositório que você acabou de criar no GitHub.
2. Antes do primeiro deploy (ou depois, em Project Settings → Storage), crie um banco: **Storage → Create Database → Postgres**. O Vercel já injeta `POSTGRES_URL` automaticamente no projeto.
3. Em **Project Settings → Environment Variables**, adicione:
   - `SPOTIFY_CLIENT_ID`
   - `SPOTIFY_CLIENT_SECRET`
   - `PUBLIC_URL` → a URL que o Vercel te der (ex: `https://som-da-academia.vercel.app`), pra o QR code apontar pro lugar certo.
4. Deploy. Pronto — `/staff` e `/sugerir` já funcionam na URL pública, sem precisar de rede local nem do PC da recepção ligado o tempo todo.

Depois do primeiro deploy, qualquer `git push` pra `main` publica uma nova versão automaticamente.

## Próximos passos sugeridos

1. **Proteger o painel com senha/PIN**: hoje `/staff` e `/api/*` (inclusive `/api/spotify/token`) não pedem login — quem souber a URL do painel controla o som.
2. **Dashboard de reclamações**: registrar "alguém reclamou de X agora" no painel — em poucas semanas você teria dados reais de quais músicas/horários geram mais atrito.
3. **Catálogo local**: hoje a busca é só Spotify. Pra incluir os arquivos locais, dá pra adicionar uma segunda fonte de busca com um catálogo cadastrado manualmente.
