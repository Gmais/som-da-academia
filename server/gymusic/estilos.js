/**
 * Catálogo da curadoria das playlists "Playlist Gymusic Manhã/Tarde/Noite".
 *
 * Cada estilo tem:
 *  - idade: afinidade (0 a 1) com cada faixa etária, na ordem de FAIXAS
 *    (até 20, 21-30, 31-40, 41-50, 51-60, acima de 60). O gosto musical acompanha a
 *    década em que a pessoa era jovem: flashback pesa mais para 41+, pop atual para 30-.
 *  - sexo: multiplicador para o público feminino (F) e masculino (M).
 *  - periodo: multiplicador por período (manhã mais leve e "pra cima", noite mais pesada).
 *  - musicas: "Artista - Título", todas animadas (ritmo de treino). Cada uma é procurada no
 *    Deezer; versão explícita, karaokê ou cover é descartada. Quando as músicas de um estilo
 *    acabam (ou foram excluídas), entram as mais tocadas dos mesmos artistas.
 */

const FAIXAS = ['ate_20', '21_30', '31_40', '41_50', '51_60', 'acima_60'];

const ESTILOS = [
  {
    id: 'pop_atual',
    nome: 'Pop internacional atual',
    idade: [1.0, 1.0, 0.7, 0.45, 0.25, 0.15],
    sexo: { F: 1.1, M: 0.9 },
    periodo: { manha: 1.0, tarde: 1.0, noite: 1.0 },
    musicas: [
      'Dua Lipa - Levitating', "Dua Lipa - Don't Start Now", 'Dua Lipa - Physical', 'Dua Lipa - Houdini',
      'The Weeknd - Blinding Lights', 'The Weeknd - Save Your Tears', 'Harry Styles - As It Was',
      'Harry Styles - Watermelon Sugar', 'Miley Cyrus - Flowers', 'Mark Ronson - Uptown Funk',
      'Bruno Mars - 24K Magic', 'Bruno Mars - Finesse', 'Taylor Swift - Shake It Off', 'Ed Sheeran - Shape of You',
      'Ed Sheeran - Bad Habits', "Justin Timberlake - Can't Stop the Feeling!", 'Pharrell Williams - Happy',
      'Sia - Cheap Thrills', 'Camila Cabello - Havana', 'Lizzo - About Damn Time', 'Doja Cat - Say So',
      'Ariana Grande - Break Free', 'Katy Perry - Roar', 'Meghan Trainor - All About That Bass',
      'Jason Derulo - Want to Want Me', 'Sabrina Carpenter - Espresso', 'Charlie Puth - Attention',
      "Shawn Mendes - There's Nothing Holdin' Me Back", 'Tate McRae - greedy', 'Benson Boone - Beautiful Things',
    ],
  },
  {
    id: 'pop_dance_2000',
    nome: 'Pop e dance anos 2000',
    idade: [0.4, 0.9, 1.0, 0.8, 0.45, 0.25],
    sexo: { F: 1.1, M: 0.9 },
    periodo: { manha: 1.0, tarde: 1.0, noite: 1.1 },
    musicas: [
      'Black Eyed Peas - I Gotta Feeling', 'Black Eyed Peas - Pump It', "Rihanna - Don't Stop the Music",
      'Rihanna - Only Girl (In the World)', 'Rihanna - We Found Love', 'Beyoncé - Crazy in Love',
      'Beyoncé - Single Ladies (Put a Ring on It)', 'Lady Gaga - Just Dance', 'Lady Gaga - Poker Face',
      'Lady Gaga - Bad Romance', "Shakira - Hips Don't Lie", 'Shakira - Waka Waka (This Time for Africa)',
      'Shakira - Whenever, Wherever', 'Britney Spears - Toxic', 'Britney Spears - Womanizer',
      'Pitbull - Give Me Everything', 'Pitbull - Timber', 'Katy Perry - Hot n Cold', 'P!nk - So What',
      'P!nk - Raise Your Glass', 'Jennifer Lopez - On the Floor', 'Nelly Furtado - Maneater',
      'LMFAO - Party Rock Anthem', 'Flo Rida - Good Feeling', "Usher - DJ Got Us Fallin' in Love",
      "Kylie Minogue - Can't Get You out of My Head", 'Maroon 5 - Moves Like Jagger', 'OneRepublic - Counting Stars',
      'Sean Paul - Temperature', 'Christina Aguilera - Candyman',
    ],
  },
  {
    id: 'flashback',
    nome: 'Flashback anos 70, 80 e 90',
    idade: [0.1, 0.25, 0.6, 1.0, 1.0, 0.9],
    sexo: { F: 1.05, M: 0.95 },
    periodo: { manha: 1.2, tarde: 1.0, noite: 0.8 },
    musicas: [
      'Madonna - Like a Prayer', 'Madonna - Vogue', 'Madonna - Hung Up', 'Michael Jackson - Billie Jean',
      'Michael Jackson - Beat It', "Michael Jackson - Don't Stop 'Til You Get Enough",
      'Whitney Houston - I Wanna Dance with Somebody (Who Loves Me)', 'Cyndi Lauper - Girls Just Want to Have Fun',
      'a-ha - Take On Me', "Queen - Don't Stop Me Now", "Bon Jovi - Livin' on a Prayer", 'Gloria Gaynor - I Will Survive',
      'Village People - Y.M.C.A.', 'Haddaway - What Is Love', 'Ace of Base - All That She Wants', 'Ace of Base - The Sign',
      'Corona - The Rhythm of the Night', "Dr. Alban - It's My Life", 'La Bouche - Be My Lover', 'Spice Girls - Wannabe',
      "Backstreet Boys - Everybody (Backstreet's Back)", 'Cher - Believe', 'Eurythmics - Sweet Dreams (Are Made of This)',
      'Survivor - Eye of the Tiger', 'Kenny Loggins - Footloose', 'Earth, Wind & Fire - September',
      'Kool & The Gang - Celebration', 'ABBA - Dancing Queen', 'ABBA - Gimme! Gimme! Gimme! (A Man After Midnight)',
      "The Pointer Sisters - I'm So Excited", 'Tina Turner - The Best', '2 Unlimited - No Limit',
      'Snap! - Rhythm Is a Dancer', 'Gala - Freed from Desire', 'Irene Cara - Flashdance... What a Feeling',
    ],
  },
  {
    id: 'sertanejo',
    nome: 'Sertanejo',
    idade: [0.7, 0.9, 0.9, 0.8, 0.7, 0.6],
    sexo: { F: 1.15, M: 0.85 },
    periodo: { manha: 1.0, tarde: 1.0, noite: 1.0 },
    musicas: [
      'Ana Castela - Pipoco', 'Ana Castela - Nosso Quadro', 'Jorge & Mateus - Propaganda', 'Jorge & Mateus - Os Anjos Cantam',
      'Gusttavo Lima - Balada', 'Gusttavo Lima - Bloqueado', 'Luan Santana - Te Esperando', 'Luan Santana - Meteoro',
      'Maiara & Maraisa - Medo Bobo', 'Simone Mendes - Erro Gostoso', 'Zé Neto & Cristiano - Notificação Preferida',
      'Zé Neto & Cristiano - Largado às Traças', 'Michel Teló - Ai Se Eu Te Pego', 'Matheus & Kauan - Que Sorte a Nossa',
      'Israel & Rodolffo - Batom de Cereja', 'Hugo & Guilherme - Mal Feito', 'Henrique & Juliano - Liberdade Provisória',
      'Marília Mendonça - Todo Mundo Vai Sofrer', 'Naiara Azevedo - 50 Reais', 'Gustavo Mioto - Impressionando os Anjos',
      'Bruno & Marrone - Dormi na Praça', 'Chitãozinho & Xororó - Evidências', 'Leonardo - Entre Tapas e Beijos',
      'César Menotti & Fabiano - Leilão', 'Victor & Leo - Borboletas', 'Paula Fernandes - Pássaro de Fogo',
      'Wesley Safadão - Camarote', 'Guilherme & Benuto - Haja Colírio',
    ],
  },
  {
    id: 'brasil_pop',
    nome: 'Pop nacional, axé e pagode',
    idade: [0.6, 0.8, 0.85, 0.8, 0.7, 0.6],
    sexo: { F: 1.1, M: 0.9 },
    periodo: { manha: 1.0, tarde: 1.1, noite: 0.9 },
    musicas: [
      'Anitta - Show das Poderosas', 'Anitta - Bang', 'Ivete Sangalo - Sorte Grande', 'Ivete Sangalo - Festa',
      'Claudia Leitte - Largadinho', 'Claudia Leitte - Exttravasa', 'Ludmilla - Favela Chegou', 'Pabllo Vittar - K.O.',
      'Pabllo Vittar - Corpo Sensual', 'Parangolé - Rebolation', 'Léo Santana - Contatinho', 'Psirico - Lepo Lepo',
      'É o Tchan - Segura o Tchan', 'Ferrugem - Pirata e Tesouro', 'IZA - Pesadão', 'IZA - Dona de Mim',
      'Gloria Groove - Bonekinha', 'Gloria Groove - A Queda', 'Jão - Idiota', 'Daniela Mercury - O Canto da Cidade',
      'Netinho - Milla', 'Timbalada - Beija-Flor', 'Banda Eva - Eva', 'Kevinho - Olha a Explosão',
      'Luísa Sonza - Modo Turbo', 'Thiaguinho - Falta Você',
    ],
  },
  {
    id: 'brasil_classicos',
    nome: 'Clássicos brasileiros animados',
    idade: [0.1, 0.25, 0.5, 0.8, 1.0, 1.0],
    sexo: { F: 1.0, M: 1.0 },
    periodo: { manha: 1.2, tarde: 1.1, noite: 0.6 },
    musicas: [
      'Tim Maia - Do Leme ao Pontal', 'Tim Maia - Descobridor dos Sete Mares', 'Tim Maia - Sossego',
      'Jorge Ben Jor - País Tropical', 'Jorge Ben Jor - Taj Mahal', 'Jorge Ben Jor - Fio Maravilha',
      'Lulu Santos - Toda Forma de Amor', 'Lulu Santos - Tempos Modernos', 'Lulu Santos - Como uma Onda',
      'Skank - Garota Nacional', 'Skank - Vamos Fugir', 'Skank - É uma Partida de Futebol',
      'Os Paralamas do Sucesso - Alagados', 'Os Paralamas do Sucesso - Óculos', 'Blitz - Você Não Soube Me Amar',
      'Kid Abelha - Como Eu Quero', 'Kid Abelha - Fixação', 'Rita Lee - Lança Perfume', 'Ritchie - Menina Veneno',
      'Roupa Nova - Whisky a Go-Go', 'Gilberto Gil - Toda Menina Baiana', 'Novos Baianos - Brasil Pandeiro',
      'Sandra de Sá - Olhos Coloridos', 'Biquini Cavadão - Vento Ventania', 'Titãs - Sonífera Ilha',
      'Barão Vermelho - Pro Dia Nascer Feliz', 'Seu Jorge - Burguesinha', 'Jota Quest - Fácil', 'Jota Quest - Na Moral',
    ],
  },
  {
    id: 'eletronica',
    nome: 'Eletrônica',
    idade: [0.8, 1.0, 0.8, 0.5, 0.3, 0.15],
    sexo: { F: 0.95, M: 1.05 },
    periodo: { manha: 0.9, tarde: 1.0, noite: 1.3 },
    musicas: [
      'Alok - Hear Me Now', 'Alok - Ocean', 'Calvin Harris - Summer', 'Calvin Harris - Feel So Close',
      'Calvin Harris - This Is What You Came For', 'Calvin Harris - One Kiss', 'David Guetta - Titanium',
      "David Guetta - I'm Good (Blue)", 'David Guetta - Without You', 'Avicii - Levels', 'Avicii - Wake Me Up',
      'Avicii - The Nights', 'Martin Garrix - Animals', 'Martin Garrix - Scared to Be Lonely', 'Kygo - Firestone',
      'Tiësto - The Business', "Swedish House Mafia - Don't You Worry Child", 'Zedd - Clarity', 'Zedd - Stay the Night',
      'Clean Bandit - Rather Be', 'Major Lazer - Lean On', 'Major Lazer - Light It Up', 'The Chainsmokers - Closer',
      "The Chainsmokers - Don't Let Me Down", 'Marshmello - Happier', 'Alan Walker - Faded', 'Robin Schulz - Sugar',
      'Lost Frequencies - Are You With Me', 'Felix Jaehn - Ain’t Nobody (Loves Me Better)',
      'Purple Disco Machine - Hypnotized', 'Meduza - Piece Of Your Heart',
    ],
  },
  {
    id: 'rock',
    nome: 'Rock e pop rock',
    idade: [0.4, 0.6, 0.7, 0.8, 0.7, 0.5],
    sexo: { F: 0.8, M: 1.25 },
    periodo: { manha: 0.8, tarde: 0.9, noite: 1.2 },
    musicas: [
      'Imagine Dragons - Believer', 'Imagine Dragons - Thunder', 'Imagine Dragons - Radioactive', 'Imagine Dragons - Enemy',
      'Queen - We Will Rock You', 'Queen - Another One Bites the Dust', 'AC/DC - Thunderstruck', 'AC/DC - Back In Black',
      "Bon Jovi - It's My Life", 'Linkin Park - Numb', 'Linkin Park - In the End', 'Foo Fighters - The Pretender',
      'Foo Fighters - Everlong', 'The White Stripes - Seven Nation Army', "Guns N' Roses - Welcome to the Jungle",
      "Guns N' Roses - Sweet Child O' Mine", 'Europe - The Final Countdown', "Twisted Sister - We're Not Gonna Take It",
      'The Killers - Mr. Brightside', 'Red Hot Chili Peppers - Can\'t Stop', 'Charlie Brown Jr. - Zóio de Lula',
      'Capital Inicial - Natasha', 'CPM 22 - Um Minuto para o Fim do Mundo', 'Pitty - Admirável Chip Novo',
      'Skillet - Monster', 'Muse - Uprising', 'Green Day - Basket Case', "The Offspring - The Kids Aren't Alright",
      'Blink-182 - All the Small Things', 'Legião Urbana - Tempo Perdido',
    ],
  },
  {
    id: 'treino_pesado',
    nome: 'Hip-hop e energia',
    idade: [1.0, 0.9, 0.45, 0.2, 0.1, 0.05],
    sexo: { F: 0.75, M: 1.3 },
    periodo: { manha: 0.6, tarde: 0.9, noite: 1.3 },
    musicas: [
      "Eminem - 'Till I Collapse", 'Eminem - Lose Yourself', 'Eminem - Not Afraid', 'Kanye West - Stronger',
      "Macklemore & Ryan Lewis - Can't Hold Us", 'Macklemore & Ryan Lewis - Downtown', 'Black Eyed Peas - Boom Boom Pow',
      'OutKast - Hey Ya!', "Will Smith - Gettin' Jiggy Wit It", "MC Hammer - U Can't Touch This", 'House of Pain - Jump Around',
      "Run-DMC - It's Tricky", 'Beastie Boys - Sabotage', 'Fort Minor - Remember the Name', 'Post Malone - Circles',
      'Post Malone - Sunflower', 'Lil Nas X - Old Town Road', 'Coolio - Gangsta\'s Paradise', 'Jay-Z - Numb / Encore',
      'Kendrick Lamar - HUMBLE.', 'Travis Scott - SICKO MODE', 'Drake - Nice For What', 'Missy Elliott - Lose Control',
      'Nelly - Hot In Herre',
    ],
  },
];

module.exports = { FAIXAS, ESTILOS };
