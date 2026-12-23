// Regras e textos da pausa no envio de elogios (servidor e tela).

export const KUDOS_PAUSE_DAYS = 2;
/** Pessoas diferentes barradas no mesmo dia: avisa a partir da 3ª, pausa na 5ª. */
export const KUDOS_STRIKE_WARN = 3;
export const KUDOS_STRIKE_LIMIT = 5;

export function formatPauseEnd(iso: string): string {
  return new Date(iso)
    .toLocaleString("pt-BR", {
      timeZone: "America/Sao_Paulo",
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
    .replace(", ", " às ");
}

const PAUSED_PREFIX = "Seu envio de elogios está pausado";

export function kudosPausedMessage(until: string): string {
  return (
    `${PAUSED_PREFIX} até ${formatPauseEnd(until)}. Foram muitos elogios seguidos que pareceram frases prontas, ` +
    "e aqui a gente quer os que vêm do coração. O resto do app continua normal."
  );
}

export function isKudosPausedError(e: unknown): boolean {
  return e instanceof Error && e.message.includes(PAUSED_PREFIX);
}

export type StrikeOutcome = { kind: "ok" } | { kind: "warn"; message: string } | { kind: "pause" };

/** Recebe quem seriam os destinatários das tentativas barradas de hoje. */
export function strikeOutcome(recipients: string[]): StrikeOutcome {
  const people = new Set(recipients).size;
  if (people >= KUDOS_STRIKE_LIMIT) return { kind: "pause" };
  if (people >= KUDOS_STRIKE_WARN) {
    const left = KUDOS_STRIKE_LIMIT - people;
    return {
      kind: "warn",
      message: `Atenção: com mais ${left} ${left === 1 ? "elogio assim" : "elogios assim"} hoje, seu envio fica pausado por ${KUDOS_PAUSE_DAYS} dias.`,
    };
  }
  return { kind: "ok" };
}
