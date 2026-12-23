// Server-only. Pausa de 2 dias no ENVIO de elogios pra quem insiste em mandar
// frase pronta em massa. Não mexe em check-in, pesquisas, pontos já ganhos nem
// nos elogios recebidos. Conta PESSOAS diferentes barradas no mesmo dia:
// reescrever o elogio pra mesma pessoa conta uma vez só, então quem está
// tentando acertar um elogio verdadeiro não é punido.
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { startOfTodaySaoPaulo } from "@/lib/checkin-gate.server";
import { formatPauseEnd, KUDOS_PAUSE_DAYS, kudosPausedMessage, strikeOutcome } from "@/lib/kudos-pause";

/** Fim da pausa ativa, ou null. */
export async function activeKudosPause(userId: string): Promise<string | null> {
  const { data, error } = await supabaseAdmin
    .from("kudos_pauses")
    .select("paused_until")
    .eq("user_id", userId)
    .is("released_at", null)
    .gt("paused_until", new Date().toISOString())
    .order("paused_until", { ascending: false })
    .limit(1);
  if (error) {
    console.error("[elogios] kudos_pauses indisponível:", error.message);
    return null;
  }
  return data?.[0]?.paused_until ?? null;
}

export async function assertKudosNotPaused(userId: string): Promise<void> {
  const until = await activeKudosPause(userId);
  if (until) throw new Error(kudosPausedMessage(until));
}

/**
 * Registra uma tentativa barrada e devolve o aviso pra juntar na mensagem
 * ("" se ainda não é hora de avisar). Ao bater o limite, pausa e lança.
 */
export async function registerKudosStrike(
  userId: string,
  toUser: string,
  reason: "ready_made" | "too_fast",
): Promise<string> {
  const { error } = await supabaseAdmin.from("kudos_strikes").insert({ user_id: userId, to_user: toUser, reason });
  if (error) {
    console.error("[elogios] kudos_strikes indisponível:", error.message);
    return "";
  }

  // Conta do início do dia ou da última pausa liberada/encerrada, o que for
  // mais recente: quem foi liberado recomeça do zero.
  const { data: lastPause } = await supabaseAdmin
    .from("kudos_pauses")
    .select("paused_until, released_at")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(1);
  const pauseEnd = lastPause?.[0] ? (lastPause[0].released_at ?? lastPause[0].paused_until) : null;
  const dayStart = startOfTodaySaoPaulo();
  const since = pauseEnd && new Date(pauseEnd) > new Date(dayStart) ? pauseEnd : dayStart;

  const { data: strikes } = await supabaseAdmin
    .from("kudos_strikes")
    .select("to_user")
    .eq("user_id", userId)
    .gte("created_at", since);
  const outcome = strikeOutcome((strikes ?? []).map((s) => s.to_user));
  if (outcome.kind === "ok") return "";
  if (outcome.kind === "warn") return ` ${outcome.message}`;

  const until = new Date(Date.now() + KUDOS_PAUSE_DAYS * 86_400_000).toISOString();
  const { error: pauseError } = await supabaseAdmin.from("kudos_pauses").insert({ user_id: userId, paused_until: until });
  if (pauseError) {
    console.error("[elogios] não gravou a pausa:", pauseError.message);
    return "";
  }
  await supabaseAdmin.from("notifications").insert({
    user_id: userId,
    title: "Envio de elogios pausado",
    body: `Muitos elogios seguidos pareceram frases prontas. Você volta a enviar em ${formatPauseEnd(until)}.`,
    created_by: userId,
  });
  throw new Error(kudosPausedMessage(until));
}
