/**
 * Every word of the page that shows the app, in one place. Brazilian Portuguese only: the page
 * speaks to one reader, and its language switch changes the app on the stage, not the page.
 *
 * A scene's `name` is its key in the scene tables (`scenes.ts`, `settings-scenes.ts`); `label` is
 * what the person reads on its button, `note` the one line about what to notice.
 */

export interface SceneWords {
  name: string;
  label: string;
  note: string;
  /** A scene of the settings window. Left out: a scene of the panel. */
  settings?: true;
}

export interface SceneGroup {
  /** Left out for the one scene that leads the list. */
  label?: string;
  scenes: SceneWords[];
}

const ERRORS = "Cada erro diz o que houve e o que fazer.";

export const GROUPS: SceneGroup[] = [
  {
    scenes: [
      {
        name: "story",
        label: "Chamada ensaiada",
        note: "Uma chamada inteira em menos de um minuto, que recomeça sozinha: dois pedidos de trabalho, uma permissão, o resultado.",
      },
    ],
  },
  {
    label: "Antes",
    scenes: [
      {
        name: "picker",
        label: "Escolher a sessão",
        note: "Antes da chamada: escolher a sessão e ligar, com um clique ou com Enter.",
      },
      {
        name: "not-paired",
        label: "Sem parear",
        note: "Sem chave neste Mac, o painel diz isso e leva aos ajustes.",
      },
      {
        name: "connecting",
        label: "Conectando",
        note: "Ligando: quatro passos, cada um marcado quando acontece.",
      },
    ],
  },
  {
    label: "Conversa",
    scenes: [
      {
        name: "listening",
        label: "Ouvindo",
        note: "A palavra entre colchetes é o estado da conversa, em letra grande.",
      },
      {
        name: "user-speaking",
        label: "Você fala",
        note: "Sua voz aparece na pista do microfone, em barras cheias. O texto da fala chega depois, inteiro.",
      },
      {
        name: "ravi-speaking",
        label: "Ravi fala",
        note: "A voz do Ravi aparece na pista da saída, em barras vazadas: a forma, não a cor, diz quem fala.",
      },
      {
        name: "muted",
        label: "Mudo",
        note: "Mudo fica em vermelho, conta o tempo, e o botão diz como voltar. Na barra de menus, mudo vem com o relógio da chamada.",
      },
    ],
  },
  {
    label: "Trabalho",
    scenes: [
      {
        name: "working",
        label: "Trabalhando",
        note: "A voz é só boca e ouvido. O trabalho de verdade é da sessão: aparece em azul, na pista da sessão e na faixa do pedido.",
      },
      {
        name: "approval",
        label: "Pede permissão",
        note: "Permissão é sempre no pedido exato: ler até o fim e segurar Aprovar. Voz e teclado não aprovam.",
      },
      {
        name: "result",
        label: "Resultado",
        note: "O resultado chega falado e fica escrito, para copiar.",
      },
    ],
  },
  {
    label: "Aperto",
    scenes: [
      {
        name: "reconnecting",
        label: "Reconectando",
        note: "Quando a conexão cai, o painel diz há quanto tempo. O trabalho segue na sessão.",
      },
      {
        name: "limit-warning",
        label: "Perto do limite",
        note: "Perto do limite de tempo ou de custo, um aviso neutro: nem amarelo, nem vermelho. A contagem fica no cabeçalho.",
      },
      {
        name: "folded",
        label: "Recolhido",
        note: "Recolhido, o painel vira uma linha com uma pista fina. A chamada continua à vista.",
      },
    ],
  },
  {
    label: "Fim",
    scenes: [
      {
        name: "ended",
        label: "Encerrada",
        note: "Encerrar a chamada não cancela o trabalho. O fim diz o que ficou rodando.",
      },
      { name: "error-server", label: "Servidor fora", note: ERRORS },
      { name: "error-mic", label: "Microfone bloqueado", note: ERRORS },
    ],
  },
  {
    label: "Ajustes",
    scenes: [
      {
        name: "unpaired",
        label: "Parear",
        note: "Parear é dar o endereço do Ravi e colar a chave deste Mac. O comando que cria a chave está na janela, pronto para copiar.",
        settings: true,
      },
      {
        name: "checking-ok",
        label: "Teste passou",
        note: "O teste mostra cada passo que passou: servidor, chave, sessões liberadas, voz ao vivo.",
        settings: true,
      },
      {
        name: "key-expired",
        label: "Chave vencida",
        note: "Quando o teste para, ele diz qual passo falhou e o que fazer.",
        settings: true,
      },
      {
        name: "paired",
        label: "Pareado",
        note: "Pareado: o endereço, o fim da chave e há quanto tempo foi salva. Dá para testar, trocar a chave ou esquecer.",
        settings: true,
      },
      {
        name: "audio",
        label: "Áudio",
        note: "Microfone, saída e sons de aviso. Durante a chamada, a troca também se faz pelo painel.",
        settings: true,
      },
      {
        name: "general",
        label: "Geral",
        note: "Atalhos que valem no Mac inteiro, aparência, idioma e abrir ao iniciar o Mac.",
        settings: true,
      },
    ],
  },
];

export const SCENE_LIST: SceneWords[] = GROUPS.flatMap((group) => group.scenes);

export const PAGE = {
  name: "Ravi Live",
  tagline: "Voz ao vivo com as sessões do Ravi, no Mac.",
  truth: "Isto é o código do app rodando no navegador, com uma chamada ensaiada. Nada aqui fala com um servidor.",

  scenes: "Cenas",
  notice: "Repare",
  // In place of the scene's line while the person has the panel out of sight.
  hidden: "O painel está oculto. O item da barra de menus mostra de novo.",
  showPanel: "Mostrar o painel",
  previous: "Cena anterior",
  next: "Próxima cena",
  place: (at: number, of: number) => `${at} de ${of}`,

  theme: "Aparência",
  light: "claro",
  dark: "escuro",
  language: "Idioma",
  portuguese: "português",
  english: "english",
  anchor: "Borda",
  top: "preso em cima",
  bottom: "preso embaixo",

  stage: "O app em um desktop desenhado",
  menus: ["Editor", "Arquivo", "Editar", "Ver", "Janela"],
  item: "Ravi Live na barra de menus. Mostra ou oculta o painel.",
  itemIdle: "sem chamada",
  closeSettings: "Fechar os ajustes",
  sheetTitle: "contrato-convit.txt",
  termTitle: "automacoes",
} as const;

/** A stretch of a line. `face` and `tone` show what the line says, on the line itself. */
export interface Part {
  text: string;
  face?: "serif" | "mono";
  tone?: "mark" | "stop" | "work";
}

export const PRINCIPLES: { title: string; lines: Part[][] } = {
  title: "O que guia o desenho",
  lines: [
    [
      { text: "Palavras como interface: " },
      { text: "o que é dito em serifa", face: "serif" },
      { text: ", " },
      { text: "o que a máquina faz em mono", face: "mono" },
      { text: "." },
    ],
    [{ text: "Duas coisas separadas: a conversa de agora e o trabalho que a sessão faz por trás." }],
    [{ text: "Três pistas no tempo: microfone, saída e sessão, nos últimos 30 segundos." }],
    [{ text: "Os botões não saem do lugar: ficam na borda que o painel segura." }],
    [
      { text: "Só aparece o que o sistema sabe de verdade. O que é estimativa leva um til: " },
      { text: "~US$ 0,03", face: "mono" },
      { text: "." },
    ],
    [
      { text: "Amarelo", tone: "mark" },
      { text: " é só permissão, " },
      { text: "vermelho", tone: "stop" },
      { text: " é só desligado ou parado, " },
      { text: "azul", tone: "work" },
      { text: " é só trabalho." },
    ],
  ],
};

export const DIRECTIONS = {
  title: "Quatro direções, uma síntese",
  // The last sentence is tied together: it names what the four pictures are for, and must not break
  // in two. Nor does a line end on the "e" before it.
  lead: "Quatro protótipos foram julgados por três olhares: leitura de relance, acabamento e\u00a0uso. O\u00a0app\u00a0é\u00a0a\u00a0síntese.",
  items: [
    {
      key: "d1",
      name: "Duas pistas",
      kept: "Ficou a faixa de tempo com a voz e o trabalho no mesmo eixo, os controles sempre no mesmo lugar e o resumo do fim: duração, custo, motivo.",
      alt: "Protótipo Duas pistas: a voz e o trabalho desenhados em uma mesma linha do tempo.",
    },
    {
      key: "d2",
      name: "Legenda",
      kept: "A base do visual: fala em serifa, máquina em mono, o estado em uma palavra entre colchetes.",
      alt: "Protótipo Legenda: a conversa em serifa, com o estado entre colchetes, e os passos do trabalho em mono.",
    },
    {
      key: "d3",
      name: "Bancada",
      kept: "Ficou a barra de menus em palavras (aprovar 4:31, mudo, reconectando) e o nome da ferramenta, em forma legível, ao lado do passo em andamento.",
      alt: "Protótipo Bancada: um painel de instrumentos, com o nome de cada ferramenta ao lado do passo.",
    },
    {
      key: "d4",
      name: "Ilha",
      kept: "Ficou o aprovar segurando o botão, a forma recolhida em uma linha e o botão de voltar o microfone com o atalho.",
      alt: "Protótipo Ilha: blocos soltos sob a barra de menus, com o pedido de permissão e o botão de segurar para aprovar.",
    },
  ],
} as const;

export const ON_THE_MAC = {
  title: "O que só dá para julgar no Mac",
  text: "O desfoque do próprio sistema atrás do painel, os atalhos globais, o item na barra de menus de verdade e o áudio de uma chamada real. Isso é o próximo passo: rodar no Mac.",
} as const;
