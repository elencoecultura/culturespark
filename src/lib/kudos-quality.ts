// Qualidade do elogio: o elogio é ilimitado, então o que segura o "elogio só
// pra pontuar" é o conteúdo. Regras (todas locais, sem IA externa, pra não
// mandar mensagem do elenco pra fora):
//   1. mínimo de 6 palavras;
//   2. sem palavra/frase repetida em sequência ("parabéns parabéns...");
//   3. sem sequência aleatória de letras ou palavras soltas sem ligação;
//   4. precisa ter contexto: pelo menos 2 palavras que contem o QUE a pessoa
//      fez, além de elogio genérico ("bom trabalho", "você é demais");
//   5. não pode ser praticamente igual a um elogio que a MESMA pessoa já
//      mandou (trocar uma palavra ou dois emojis não engana a comparação).
//   6. não pode ser "frase pronta" (motivacional, copiada ou gerada por IA):
//      texto abstrato sem NADA concreto da pessoa, do momento ou do trabalho;
//   7. não pode ser enviado mais rápido do que daria pra escrever (colado).
// Ninguém consegue PROVAR que um texto é de IA; por isso o item 6 só pede pra
// reescrever, e a pausa de 2 dias depende de insistência (kudos-guard).
// A comparação do item 5 é só com o histórico de quem envia: duas pessoas
// mandando elogios parecidos por atitudes parecidas não é manipulação.

export const KUDOS_MIN_WORDS = 6;
export const KUDOS_SIMILARITY_LIMIT = 0.75;

export const KUDOS_GENTLE_MESSAGE =
  "Que tal contar um pouquinho mais sobre esse momento? Queremos reconhecer atitudes que realmente fazem a diferença na nossa história!";

export type KudosRejectReason = "too_short" | "repeated_words" | "gibberish" | "no_context" | "duplicate" | "ready_made" | "too_fast";

export type KudosVerdict = { ok: true } | { ok: false; reason: KudosRejectReason; hint: string };

const HINTS: Record<KudosRejectReason, string> = {
  too_short: `Escreva pelo menos ${KUDOS_MIN_WORDS} palavras contando o que a pessoa fez.`,
  repeated_words: "Evite repetir as mesmas palavras. Conte o que aconteceu.",
  gibberish: "Parece que o texto ficou sem sentido. Conte com suas palavras o que a pessoa fez.",
  no_context: "Conte qual atitude ou momento você quer reconhecer (o que a pessoa fez, quando, com quem).",
  ready_made: "Parece uma frase pronta. Conte com suas palavras algo que essa pessoa fez: onde foi, quando, como te ajudou.",
  too_fast: "Esse elogio veio rápido demais depois do anterior. Pense nessa pessoa e escreva com calma, com suas palavras.",
  duplicate: "Esse elogio ficou muito parecido com um que você já mandou. Conte o que foi especial dessa vez.",
};

export const kudosHint = (reason: KudosRejectReason): string => HINTS[reason];

const reject = (reason: KudosRejectReason): KudosVerdict => ({ ok: false, reason, hint: HINTS[reason] });

const stripAccents = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "");

/** Palavras normalizadas: minúsculas, sem acento, letras repetidas 3+ vezes viram 1 ("trabalhooo" → "trabalho"). */
export function tokenize(text: string): string[] {
  const words = stripAccents(text.toLowerCase()).match(/[a-z0-9ç]+/g) ?? [];
  return words.map((w) => w.replace(/(.)\1{2,}/g, "$1")).filter((w) => /[a-zç]/.test(w));
}

// Palavras de ligação: frase de verdade em português sempre tem algumas.
const FUNCTION_WORDS = new Set(
  (
    "a o as os um uma uns umas de da do das dos dum duma em no na nos nas num numa por pelo pela pelos pelas " +
    "para pra pro pras pros com sem sob sobre ate apos entre e ou mas que se como quando onde porque pois " +
    "ja nao sim tambem mais menos muito muita muitos muitas tao bem so ainda sempre nunca hoje ontem amanha " +
    "eu tu ele ela nos vos eles elas voce voces vc vcs me te lhe nos vos meu minha meus minhas teu tua teus " +
    "tuas seu sua seus suas nosso nossa nossos nossas dele dela deles delas isso isto aquilo esse essa esses " +
    "essas este esta estes estas aquele aquela todo toda todos todas cada qualquer outro outra outros outras " +
    "ao aos a la lo foi era e sao ser estar esta estao tem ter fez faz fazer " +
    "q pq tb tbm vai vou ta to tamo tmj ne"
  ).split(/\s+/),
);

// Vocabulário de elogio genérico: sozinho não conta o que aconteceu.
const GENERIC_WORDS = new Set(
  (
    "bom boa bons boas otimo otima otimos otimas excelente excelentes maravilhoso maravilhosa incrivel incriveis " +
    "top show demais legal massa fantastico fantastica sensacional espetacular perfeito perfeita lindo linda " +
    "querido querida amigo amiga amigos amigas mano brother parceiro parceira pessoa pessoas profissional " +
    "parabens obrigado obrigada obg valeu agradeco agradecer gratidao grato grata feliz felicidade sucesso " +
    "trabalho trabalhos trabalhar dia dias semana semanas mes ano inicio final tarde noite manha " +
    "deus abencoe abencoado abencoada ilumine luz paz amor carinho fe forca forcas coracao vida " +
    "tenha tenham continue continua seja sejam siga sendo ser fazendo faz fazer jeito sempre mesmo assim " +
    "especial especiais unico unica melhor melhores admiro admiracao orgulho exemplo inspiracao inspiradora inspirador " +
    "magia magico magica brilho brilhar brilhando ai ali aqui la ok kk kkk"
  ).split(/\s+/),
);

const VOWELS = /[aeiouy]/;
const KEYBOARD_RUNS = ["qwer", "wert", "erty", "rtyu", "tyui", "yuio", "uiop", "asdf", "sdfg", "dfgh", "fghj", "ghjk", "hjkl", "zxcv", "xcvb", "cvbn", "vbnm"];

function isGibberishToken(token: string): boolean {
  if (token.length > 25) return true;
  if (token.length >= 4 && !VOWELS.test(token)) return true;
  if (/[^aeiouy\s]{5,}/.test(token)) return true;
  if (KEYBOARD_RUNS.some((k) => token.includes(k))) return true;
  return false;
}

const plain = (s: string) => stripAccents(s.toLowerCase()).replace(/\s+/g, " ").trim();

// Sinais de frase pronta, com peso. Calibrados com os elogios reais do app.
const READY_MADE_SIGNALS: Array<[RegExp, number]> = [
  [/^[.\s]*["“”']|["“”]\s*$/, 2],
  [/(^|[.!?"“]\s*)que (voce|vc|sua|seu|suas|seus|cada|nunca|a|o|as|os|nao|este|esta|neste|hoje)\b/, 2],
  [/\bnunca (deixe|perca|duvide|permita|diminua|esqueca|pare|desista|subestime)\b/, 2],
  [/\bnao (deixe|permita|espere|esqueca|tenha medo|coloque limites|desista|precisa provar)\b/, 2],
  [/\b(continue|siga) (acreditando|cultivando|colocando|desenvolvendo|aprendendo|evoluindo|buscando|confiando|sonhando|sendo essa pessoa|fazendo a diferenca|brilhando|inspirando)\b/, 1],
  [/\b(acredite|lembre-se|confie|valorize|permita-se)\b/, 1],
  [/\bvoce (demonstra|mostra|representa|prova|ensina|nos lembra|contribui para mostrar) (muito bem )?(que|a ideia|a importancia)\b/, 3],
  [/\bmerecem? (muito )?(ser |todo o |todo )?(reconhec|destaq|destac|valoriz|preserv|admir)/, 2],
  [/\bnao (apenas|so|somente)\b.*\b(mas|como) (tambem|principalmente)\b/, 1],
  [/\b(diz muito sobre|pessoas (assim|como voce|com essa)|e (muito )?admiravel|e uma qualidade|qualidade rara)\b/, 1],
  [/\b(quero destacar|e importante reconhecer|uma das coisas que mais)\b/, 1],
];

const ABSTRACT_WORDS = new Set(
  (
    "potencial capacidade capacidades caminhada jornada trajetoria conquista conquistas obstaculo obstaculos desafio " +
    "desafios evolucao evoluir crescimento proposito essencia qualidade qualidades postura comprometimento compromisso " +
    "dedicacao disposicao maturidade empenho convivencia competencia competente admiravel admiraveis determinacao " +
    "persistencia esperanca sonhos possibilidades oportunidade oportunidades horizonte limitacoes comodismo valores " +
    "carater humildade simplicidade honestidade responsabilidade profissionalismo companheirismo personalidade energia " +
    "energias confianca positiva positivo simpatia gentileza atitudes agradavel inspira inspiracao transformar " +
    "transformacoes reconhecimento ambiente talento talentos grandeza pertencer coragem sabedoria futuro caminho caminhos valor"
  ).split(/\s+/),
);

// Marcas de vivência: momento, lugar, função, relação entre as duas pessoas
// ou jeito de falar do dia a dia. Uma só já basta pra não ser "frase pronta".
const LIVED_SIGNALS: RegExp[] = [
  /\b(ontem|anteontem|hoje|hj|sabado|domingo|segunda|terca|quarta|quinta|sexta|feriado|semana passada|aquele dia|esses dias|turno|plantao)\b/,
  /\b(me|nos) (ajud|ensin|orient|apoi|ouvi|ouve|acolh|salv|cobri|explic|emprest|receb|trat|chama|deix|faz|fez)/,
  /\b(comigo|contigo|a gente|te amo|te adoro|saudades?|sdds|amig[oa]|amigao|mano|irmao|brother|parceir[oa]|kkk*|haha\w*|rs)\b/,
  /\b(obrigad[oa]|obg|valeu|agradec\w+)\b/,
  /\b(salao|cozinha|recepcao|copa|caixa|loja|fila|balcao|delivery|palco|cena|personagem|comando|comandar|varinhas?|pizza|mesas?|trem|vagao|escola|aprendiz(es)?|viajantes?|modernoso|visitantes?|convidados?|gravacao|show|monitor|treinador|mestre|duende|merina|hector|kines|dora|onyra|ferrovia|crias?|criancas?|bar|estoque|limpeza|uniforme|festa|evento|ingresso|atendimento|clientes?|colega)\b/,
  /\b(minha|meu|conheci|conhecer|tenho|gosto|adoro|amei|torco|torcendo|aprendi|aprendo|lembro|te ver|te vejo)\b|😂|🤣/u,
  /\b(vcs?|tu|tua|teu|tbm|tbem|pra|q|pq|td|mt|tmj)\b/,
];

const READY_MADE_LIMIT = 3;

/** Item 6: texto motivacional/abstrato sem nenhuma marca de vivência. */
export function looksReadyMade(text: string, recipientName?: string | null): boolean {
  const t = plain(text);
  const words: string[] = t.match(/[a-z]+/g) ?? [];
  if (LIVED_SIGNALS.some((r) => r.test(t))) return false;
  const first = plain(recipientName ?? "").split(" ")[0];
  if (first.length >= 3 && words.includes(first)) return false;
  let score = Math.min(3, new Set(words.filter((w) => ABSTRACT_WORDS.has(w))).size);
  for (const [r, weight] of READY_MADE_SIGNALS) if (r.test(t)) score += weight;
  return score >= READY_MADE_LIMIT;
}

/**
 * Item 7: segundos mínimos entre o elogio anterior e este. 9 letras por
 * segundo é bem mais rápido do que alguém digita no celular, então só pega
 * texto colado em série.
 */
export function minSecondsToWrite(text: string): number {
  return Math.max(8, text.trim().length / 9);
}

function bigrams(tokens: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < tokens.length - 1; i++) out.push(`${tokens[i]} ${tokens[i + 1]}`);
  return out;
}

/** Regras que olham só o próprio texto (itens 1 a 4). */
export function assessKudosText(text: string, opts: { requireContext?: boolean; recipientName?: string | null } = {}): KudosVerdict {
  const tokens = tokenize(text);
  if (tokens.length < KUDOS_MIN_WORDS) return reject("too_short");

  // Lixo de teclado / letras soltas: "asdfgh kkkkk xptz..."
  const gibberish = tokens.filter(isGibberishToken).length;
  if (gibberish >= 2 && gibberish / tokens.length >= 0.25) return reject("gibberish");

  // Repetição: palavra que domina a frase, pouca variedade, ou frase repetida.
  const counts = new Map<string, number>();
  for (const t of tokens) counts.set(t, (counts.get(t) ?? 0) + 1);
  for (const [t, n] of counts) {
    if (!FUNCTION_WORDS.has(t) && n >= 3 && n / tokens.length >= 0.3) return reject("repeated_words");
  }
  if (tokens.length <= 30 && counts.size / tokens.length < 0.5) return reject("repeated_words");
  const bg = bigrams(tokens);
  if (bg.length >= 4) {
    const repeatedBigrams = bg.length - new Set(bg).size;
    if (repeatedBigrams / bg.length >= 0.34) return reject("repeated_words");
  }

  // Palavras soltas sem ligação nenhuma ("cadeira azul feliz rapido mesa sol").
  if (!tokens.some((t) => FUNCTION_WORDS.has(t))) return reject("gibberish");

  if (opts.requireContext ?? true) {
    const specific = new Set(
      tokens.filter((t) => t.length >= 3 && !FUNCTION_WORDS.has(t) && !GENERIC_WORDS.has(t) && !isGibberishToken(t)),
    );
    if (specific.size < 2) return reject("no_context");
    if (looksReadyMade(text, opts.recipientName)) return reject("ready_made");
  }
  return { ok: true };
}

function trigrams(text: string): Set<string> {
  const s = ` ${tokenize(text).join(" ")} `;
  const out = new Set<string>();
  for (let i = 0; i < s.length - 2; i++) out.add(s.slice(i, i + 3));
  return out;
}

/**
 * Quão parecidos são dois textos (0 a 1), por trigramas de letras: pega
 * troca de uma palavra, emoji, pontuação e acento. Se um texto é quase todo
 * o outro (colou o mesmo elogio e acrescentou "valeu!"), também conta.
 */
export function kudosSimilarity(a: string, b: string): number {
  const ta = trigrams(a);
  const tb = trigrams(b);
  if (!ta.size || !tb.size) return 0;
  let inter = 0;
  for (const g of ta) if (tb.has(g)) inter++;
  const dice = (2 * inter) / (ta.size + tb.size);
  const small = Math.min(ta.size, tb.size);
  const big = Math.max(ta.size, tb.size);
  const overlap = small / big >= 0.5 ? inter / small : 0;
  return Math.max(dice, overlap * 0.95);
}

/** Item 5: compara com elogios anteriores da mesma pessoa. */
export function findNearDuplicate(text: string, previous: string[], limit = KUDOS_SIMILARITY_LIMIT): string | null {
  for (const p of previous) if (kudosSimilarity(text, p) >= limit) return p;
  return null;
}

export function evaluateKudos(
  text: string,
  previous: string[],
  opts: { requireContext?: boolean; checkDuplicates?: boolean; recipientName?: string | null } = {},
): KudosVerdict {
  const own = assessKudosText(text, opts);
  if (!own.ok) return own;
  if ((opts.checkDuplicates ?? true) && findNearDuplicate(text, previous)) return reject("duplicate");
  return { ok: true };
}
