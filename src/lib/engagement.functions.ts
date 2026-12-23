import { createServerFn } from "@tanstack/react-start";
import { getRequestHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { isBirthdayNear, pickClientIp } from "@/lib/security-rules";
import { geoPointSchema } from "@/lib/wifi.functions";

// Moderação do Elogio Rápido: bloqueia o envio na hora (não deixa nem
// registrar) quando a mensagem tem ofensa, discriminação, ameaça ou
// conteúdo de segunda intenção/não-corporativo.
const BLOCKED_TERMS = [
  // ofensas, discriminação, ameaças
  "idiota", "imbecil", "burro", "burra", "estúpido", "estúpida", "otário", "otária",
  "vagabundo", "vagabunda", "vadia", "safada", "safado",
  "assédio", "assediar",
  "racista", "racismo", "macaco", "macaca",
  "viado", "bicha", "sapatão",
  "ameaça", "ameaçar", "matar", "morrer",
  "gorda", "gordo", "baleia", "aleijado", "aleijada", "retardado", "retardada",
  // segunda intenção / conteúdo não-corporativo
  "gostosa", "gostoso", "gostosão", "gostosona", "gostosinho", "gostosinha",
  "delícia", "delicioso", "deliciosa", "peguete",
  "lindo", "linda", "fofo", "fofa", "fofinho", "fofinha",
  "gato", "gata", "gatinho", "gatinha",
  "benzinho", "xuxu", "docinho", "gracinha",
  "cheiroso", "cheirosa", "sexy", "sensual", "tesão", "tesudo", "tesuda",
  "sarado", "sarada", "corpão", "beldade", "princesa",
  "meu amor", "paixão", "apaixonado", "apaixonada", "apaixonei",
  "flerte", "flertar", "crush", "cantada", "dar em cima",
  "namorar", "namorado", "namorada", "ficante",
];

const stripAccents = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "");

export function findBlockedTerm(text: string): string | null {
  const normalized = stripAccents(text).toLowerCase();
  for (const term of BLOCKED_TERMS) {
    const normTerm = stripAccents(term).toLowerCase();
    const pattern = new RegExp(`(^|[^a-z0-9à-ú])${normTerm}([^a-z0-9à-ú]|$)`, "i");
    if (pattern.test(normalized)) return term;
  }
  return null;
}

async function assertAdmin(supabase: any, userId: string) {
  const { data } = await supabase.rpc("has_role", { _user_id: userId, _role: "admin" });
  if (!data) throw new Error("Apenas admin");
}

const LOW_MOOD_THRESHOLD = 2;
const LOW_MOOD_STREAK = 3;

// Alerta de energia baixa: dispara pra liderança inteira (líder direto +
// gerente da casa + admin/RH), não só pro painel restrito de 2 admins.
// Dedupe via low_energy_alerts: só notifica de novo se a sequência tiver
// recomeçado (checkin mais alto no meio) desde o último alerta.
async function checkLowEnergyEscalation(context: { supabase: any; userId: string }) {
  const { data: recent } = await context.supabase
    .from("mood_checkins")
    .select("mood, created_at")
    .eq("user_id", context.userId)
    .order("created_at", { ascending: false })
    .limit(LOW_MOOD_STREAK);
  const rows = recent ?? [];
  if (rows.length < LOW_MOOD_STREAK) return;
  if (!rows.every((r: any) => r.mood <= LOW_MOOD_THRESHOLD)) return;

  const streakStart = rows[rows.length - 1].created_at;
  // Lê com service role: a RLS de low_energy_alerts só libera admin, então com
  // o token do próprio usuário o dedupe nunca achava o alerta anterior e
  // notificava a liderança de novo a cada check-in baixo.
  const { supabaseAdmin: adminForDedupe } = await import("@/integrations/supabase/client.server");
  const { data: already } = await adminForDedupe
    .from("low_energy_alerts")
    .select("id")
    .eq("user_id", context.userId)
    .gte("triggered_at", streakStart)
    .limit(1)
    .maybeSingle();
  if (already) return;

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

  const { data: prof } = await supabaseAdmin
    .from("profiles")
    .select("full_name, manager_id, negocio, attraction")
    .eq("id", context.userId)
    .maybeSingle();
  if (!prof) return;

  const recipientIds = new Set<string>();
  if (prof.manager_id) recipientIds.add(prof.manager_id);

  const negocio = prof.negocio ?? prof.attraction;
  if (negocio) {
    const { data: roleRows } = await supabaseAdmin
      .from("user_roles")
      .select("user_id")
      .eq("role", "gerente");
    const gerenteIds = (roleRows ?? []).map((r: any) => r.user_id);
    if (gerenteIds.length) {
      const { data: gerentes } = await supabaseAdmin
        .from("profiles")
        .select("id, negocio, attraction")
        .in("id", gerenteIds);
      for (const g of gerentes ?? []) {
        if (g.negocio === negocio || g.attraction === negocio) recipientIds.add(g.id);
      }
    }
  }

  const { data: admins } = await supabaseAdmin.from("user_roles").select("user_id").eq("role", "admin");
  for (const a of admins ?? []) recipientIds.add(a.user_id);

  recipientIds.delete(context.userId);
  if (recipientIds.size === 0) return;

  const title = "Alerta de energia baixa 💛";
  const body = `${prof.full_name ?? "Uma pessoa do elenco"} teve ${LOW_MOOD_STREAK} check-ins seguidos de energia baixa. Vale um cuidado próximo.`;
  await supabaseAdmin.from("notifications").insert(
    Array.from(recipientIds).map((uid) => ({
      user_id: uid,
      category: "low_energy_alert",
      title,
      body,
    })),
  );
  await supabaseAdmin
    .from("low_energy_alerts")
    .insert({ user_id: context.userId, streak_len: LOW_MOOD_STREAK });
}

export const submitMood = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        mood: z.number().int().min(1).max(5),
        note: z.string().max(500).optional(),
        geo: geoPointSchema.optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    // Só 1 check-in por dia (fuso America/Sao_Paulo, mesmo usado no streak).
    const { data: recent } = await context.supabase
      .from("mood_checkins")
      .select("created_at")
      .eq("user_id", context.userId)
      .order("created_at", { ascending: false })
      .limit(1);
    const tz = "America/Sao_Paulo";
    const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
    const last = recent?.[0]?.created_at;
    if (last && fmt.format(new Date(last as string)) === fmt.format(new Date())) {
      throw new Error("Você já fez seu check-in hoje. Até amanhã!");
    }

    // Presença: todo check-in confere se a pessoa está numa unidade (Wi-Fi da
    // lista ou raio de localização). Quem é liberado de qualquer lugar (admin,
    // liderança, Trupe, passe livre) passa direto. Sem `geo`, devolve
    // need_location e o app pede o GPS e reenvia.
    {
      const { exemptionReason, evaluatePresence } = await import("@/lib/presence.server");
      if (!(await exemptionReason(context.userId))) {
        const presence = await evaluatePresence({
          userId: context.userId,
          context: "checkin",
          ip: pickClientIp((name) => getRequestHeader(name)),
          geo: data.geo ?? null,
        });
        if (!presence.allowed) return { ok: false as const, presence };
      }
    }

    // Grava pelo servidor: o banco não aceita mais INSERT direto do browser
    // (dava pra mandar created_at retroativo e ganhar pontos de dias passados).
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin
      .from("mood_checkins")
      .insert({ user_id: context.userId, mood: data.mood, note: data.note ?? null });
    // 23505 = índice único de 1 check-in por dia (dois toques seguidos).
    if (error?.code === "23505") throw new Error("Você já fez seu check-in hoje. Até amanhã!");
    if (error) throw new Error(error.message);
    await checkLowEnergyEscalation(context);
    return { ok: true as const };
  });

// Reflexão do check-in (humor 1-3): tela de energia mostra a caixa "Reflita"
// logo após o registro e manda o texto pra cá, separado do submitMood
// porque a reflexão é opcional e vem DEPOIS do humor já estar salvo — não
// pode travar o check-in em si. Guarda no mesmo campo `note` que o admin
// de "Cuidado com o elenco" já lê (histórico individual). Não existe
// policy de UPDATE pra mood_checkins (só insert/select), então usa o
// client de service role, escopado ao check-in mais recente de HOJE do
// próprio usuário — nunca deixa editar check-in de outro dia ou de outra
// pessoa.
export const saveMoodReflection = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ reflection: z.string().min(1).max(500) }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const tz = "America/Sao_Paulo";
    const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
    const todayKey = fmt.format(new Date());

    const { data: recent } = await supabaseAdmin
      .from("mood_checkins")
      .select("id, created_at")
      .eq("user_id", context.userId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!recent || fmt.format(new Date(recent.created_at as string)) !== todayKey) {
      throw new Error("Não achei seu check-in de hoje.");
    }

    const { error } = await supabaseAdmin
      .from("mood_checkins")
      .update({ note: data.reflection.trim() })
      .eq("id", recent.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const listMyMoods = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase
      .from("mood_checkins")
      .select("*")
      .eq("user_id", context.userId)
      .order("created_at", { ascending: false })
      .limit(14);
    if (error) throw new Error(error.message);
    return data ?? [];
  });

// Lista leve de colegas (só id + nome), acessível pra qualquer pessoa logada —
// usada no seletor "pra quem" do Elogio Rápido. listUsers (admin.functions.ts)
// exige líder/admin e devolve dado sensível demais pra esse uso.
export const listColleagues = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin
      .from("profiles")
      .select("id, full_name")
      .eq("active", true)
      .order("full_name");
    if (error) throw new Error(error.message);
    return data ?? [];
  });

export const sendKudos = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        to_user: z.string().uuid(),
        message: z.string().trim().min(2).max(500),
        category: z.enum(["aniversario"]).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    {
      const { assertAction } = await import("@/lib/permissions.server");
      await assertAction(context.userId, "reconhecer");
    }
    if (data.to_user === context.userId) {
      throw new Error("Você não pode mandar um elogio pra você mesmo.");
    }
    if (findBlockedTerm(data.message)) {
      throw new Error("Essa mensagem não é apropriada pro ambiente corporativo — revise o texto e tente de novo.");
    }
    // Check-in do dia é obrigatório antes de qualquer interação.
    {
      const { assertCheckedInToday } = await import("@/lib/checkin-gate.server");
      await assertCheckedInToday(context.userId);
    }

    // Elogio é ILIMITADO por dia. O que segura o "elogio só pra pontuar" é a
    // qualidade do texto (kudos-quality.ts): mínimo de palavras, repetição,
    // texto sem sentido, falta de contexto e cópia de elogio que a própria
    // pessoa já mandou. Reprovado não grava, então não gera ponto.
    const isBirthdayKudos = data.category === "aniversario";
    const { evaluateKudos, kudosHint, minSecondsToWrite, KUDOS_GENTLE_MESSAGE } = await import("@/lib/kudos-quality");
    if (!isBirthdayKudos) {
      // Pausa de 2 dias por insistir em frase pronta (só o envio de elogios).
      const { assertKudosNotPaused, registerKudosStrike } = await import("@/lib/kudos-guard.server");
      await assertKudosNotPaused(context.userId);

      // Histórico de quem envia (90 dias) pra pegar elogio repetido com
      // pequenas trocas. Filtra "aniversario" em JS: .neq() no Postgres
      // também exclui category NULL, que é justamente o elogio normal.
      const since = new Date(Date.now() - 90 * 86_400_000).toISOString();
      const { supabaseAdmin: adminForHistory } = await import("@/integrations/supabase/client.server");
      const { data: history } = await adminForHistory
        .from("kudos")
        .select("message, category, to_user, created_at")
        .eq("from_user", context.userId)
        .gte("created_at", since)
        .order("created_at", { ascending: false })
        .limit(1000);
      const { data: recipient } = await adminForHistory
        .from("profiles")
        .select("full_name")
        .eq("id", data.to_user)
        .maybeSingle();
      const normal = (history ?? []).filter((r) => r.category !== "aniversario");
      // Para a MESMA pessoa, 1 elogio por dia: dá pra reconhecer o colega
      // todo dia, mas não acumular vários elogios no mesmo dia para a mesma
      // dupla só pra somar pontos.
      const { saoPauloDayKey } = await import("@/lib/checkin-rules");
      const today = saoPauloDayKey();
      if (normal.some((r) => r.to_user === data.to_user && saoPauloDayKey(r.created_at as string) === today)) {
        throw new Error("Você já elogiou essa pessoa hoje. Amanhã dá pra reconhecer de novo. Que tal elogiar outra pessoa do elenco?");
      }

      // Colado em série: menos tempo desde o último elogio do que daria pra escrever.
      const last = normal[0]?.created_at as string | undefined;
      if (last && (Date.now() - new Date(last).getTime()) / 1000 < minSecondsToWrite(data.message)) {
        const warning = await registerKudosStrike(context.userId, data.to_user, "too_fast");
        throw new Error(`${KUDOS_GENTLE_MESSAGE} ${kudosHint("too_fast")}${warning}`);
      }

      const verdict = evaluateKudos(data.message, normal.map((r) => r.message as string), {
        recipientName: recipient?.full_name,
      });
      if (!verdict.ok) {
        const warning =
          verdict.reason === "ready_made" ? await registerKudosStrike(context.userId, data.to_user, "ready_made") : "";
        throw new Error(`${KUDOS_GENTLE_MESSAGE} ${verdict.hint}${warning}`);
      }
    } else {
      // Aniversário: o texto padrão do app é o mesmo pra todo mundo, então
      // não compara com o histórico nem exige contexto; só o básico.
      const verdict = evaluateKudos(data.message, [], { requireContext: false, checkDuplicates: false });
      if (!verdict.ok) throw new Error(`${KUDOS_GENTLE_MESSAGE} ${verdict.hint}`);
      // Só vale como elogio de aniversário se a pessoa faz aniversário mesmo
      // (semana do aniversário, como na tela de Aniversários). Antes qualquer
      // um mandava category "aniversario" e escapava do limite diário.
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { data: target } = await supabaseAdmin
        .from("profiles")
        .select("birth_date")
        .eq("id", data.to_user)
        .maybeSingle();
      if (!isBirthdayNear(target?.birth_date ?? null)) {
        throw new Error("O elogio de aniversário só pode ser enviado na semana do aniversário da pessoa.");
      }
      // Elogio de aniversário: livre da contagem diária, mas só 1 por
      // aniversariante (janela de ~300 dias — cobre "o ano do aniversário
      // atual" sem depender de virada de ano exata).
      const since = new Date(Date.now() - 300 * 86_400_000).toISOString();
      const { data: alreadySent } = await context.supabase
        .from("kudos")
        .select("id")
        .eq("from_user", context.userId)
        .eq("to_user", data.to_user)
        .eq("category", "aniversario")
        .gte("created_at", since)
        .limit(1)
        .maybeSingle();
      if (alreadySent) {
        throw new Error("Você já mandou um feliz aniversário pra essa pessoa esse ano.");
      }
    }

    // Grava pelo servidor: o INSERT direto do browser foi revogado no banco
    // (pulava o limite diário, o cooldown e o filtro de termos).
    const { supabaseAdmin: adminForInsert } = await import("@/integrations/supabase/client.server");
    const { error } = await adminForInsert.from("kudos").insert({
      from_user: context.userId,
      to_user: data.to_user,
      message: data.message,
      category: data.category ?? null,
      flagged: false,
      flag_reason: null,
    });
    if (error) throw new Error(error.message);

    const { data: sender } = await context.supabase
      .from("profiles")
      .select("full_name")
      .eq("id", context.userId)
      .maybeSingle();
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await supabaseAdmin.from("notifications").insert({
      user_id: data.to_user,
      title: "Você recebeu um elogio! 💫",
      body: `${sender?.full_name ?? "Alguém"}: ${data.message}`,
      created_by: context.userId,
    });

    return { ok: true };
  });

export const listKudos = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    // Privado: só quem mandou ou recebeu vê o elogio — nunca um feed público.
    const { data, error } = await context.supabase
      .from("kudos")
      .select("*")
      .or(`from_user.eq.${context.userId},to_user.eq.${context.userId}`)
      .order("created_at", { ascending: false })
      .limit(30);
    if (error) throw new Error(error.message);
    const rows = data ?? [];

    const ids = rows.map((r) => r.id as string);
    const { data: likes } = ids.length
      ? await context.supabase.from("kudos_likes").select("kudos_id, user_id").in("kudos_id", ids)
      : { data: [] as Array<{ kudos_id: string; user_id: string }> };

    const countByKudos = new Map<string, number>();
    const likedByMe = new Set<string>();
    (likes ?? []).forEach((l) => {
      countByKudos.set(l.kudos_id, (countByKudos.get(l.kudos_id) ?? 0) + 1);
      if (l.user_id === context.userId) likedByMe.add(l.kudos_id);
    });

    return rows.map((r) => ({
      ...r,
      like_count: countByKudos.get(r.id as string) ?? 0,
      liked_by_me: likedByMe.has(r.id as string),
    }));
  });

// Curtir/descurtir um elogio (toggle) — só reação, sem comentário. Só quem
// mandou ou recebeu aquele elogio pode curtir (mesma regra de visibilidade
// do elogio em si, garantida pela própria RLS de kudos_likes).
export const toggleKudosLike = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ kudos_id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    // Check-in do dia é obrigatório antes de qualquer interação.
    {
      const { assertCheckedInToday } = await import("@/lib/checkin-gate.server");
      await assertCheckedInToday(context.userId);
    }
    const { data: existing } = await context.supabase
      .from("kudos_likes")
      .select("id")
      .eq("kudos_id", data.kudos_id)
      .eq("user_id", context.userId)
      .maybeSingle();

    if (existing) {
      const { error } = await context.supabase.from("kudos_likes").delete().eq("id", existing.id);
      if (error) throw new Error(error.message);
      return { liked: false };
    }

    const { error } = await context.supabase
      .from("kudos_likes")
      .insert({ kudos_id: data.kudos_id, user_id: context.userId });
    if (error) throw new Error(error.message);
    return { liked: true };
  });

// Admin/RH: elogios sinalizados pela moderação leve, pra revisão.
export const listFlaggedKudos = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: rows, error } = await supabaseAdmin
      .from("kudos")
      .select("id, from_user, to_user, message, flag_reason, created_at")
      .eq("flagged", true)
      .order("created_at", { ascending: false });
    if (error) throw new Error(error.message);

    const ids = Array.from(new Set((rows ?? []).flatMap((r) => [r.from_user, r.to_user])));
    const { data: profs } = ids.length
      ? await supabaseAdmin.from("profiles").select("id, full_name").in("id", ids)
      : { data: [] as Array<{ id: string; full_name: string }> };
    const nameById = new Map((profs ?? []).map((p) => [p.id, p.full_name]));

    return (rows ?? []).map((r) => ({
      ...r,
      from_name: nameById.get(r.from_user) ?? "Alguém",
      to_name: nameById.get(r.to_user) ?? "Alguém",
    }));
  });

export const resolveFlaggedKudos = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.from("kudos").update({ flagged: false }).eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

// Admin/RH: ver TODOS os elogios (não só os sinalizados por palavra) — bullying
// e assédio quase nunca usam os termos bloqueados, então revisão de conteúdo
// livre é a única forma real de pegar isso.
export const listAllKudos = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        search: z.string().trim().max(120).optional(),
        limit: z.number().int().min(1).max(500).default(200),
      })
      .parse(d ?? {}),
  )
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // Busca (quando houver) bate tanto no texto da mensagem quanto no nome de
    // quem manda/recebe — por isso filtra em memória depois de resolver os
    // nomes, em vez de filtrar já na query (não dá pra fazer ILIKE em nome
    // de outra tabela numa query só).
    const fetchLimit = data.search ? 500 : data.limit;
    const { data: rows, error } = await supabaseAdmin
      .from("kudos")
      .select("id, from_user, to_user, message, category, flagged, flag_reason, created_at")
      .order("created_at", { ascending: false })
      .limit(fetchLimit);
    if (error) throw new Error(error.message);

    const ids = Array.from(new Set((rows ?? []).flatMap((r) => [r.from_user, r.to_user])));
    const { data: profs } = ids.length
      ? await supabaseAdmin.from("profiles").select("id, full_name").in("id", ids)
      : { data: [] as Array<{ id: string; full_name: string }> };
    const nameById = new Map((profs ?? []).map((p) => [p.id, p.full_name]));

    let result = (rows ?? []).map((r) => ({
      ...r,
      from_name: nameById.get(r.from_user) ?? "Alguém",
      to_name: nameById.get(r.to_user) ?? "Alguém",
    }));

    if (data.search) {
      const term = data.search.toLowerCase();
      result = result
        .filter(
          (r) =>
            r.message.toLowerCase().includes(term) ||
            r.from_name.toLowerCase().includes(term) ||
            r.to_name.toLowerCase().includes(term),
        )
        .slice(0, data.limit);
    }

    return result;
  });

// Admin/RH: remove um elogio identificado como abusivo/bullying na revisão manual.
export const deleteKudos = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.from("kudos").delete().eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const leaderOverview = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    // "leader" não existe mais como papel (virou "lider"/"gerente"/"direcao").
    const checks = await Promise.all(
      (["admin", "lider", "leader", "gerente", "direcao"] as const).map((role) =>
        context.supabase.rpc("has_role", { _user_id: context.userId, _role: role }),
      ),
    );
    if (!checks.some((c: any) => c.data)) throw new Error("Forbidden");
    const since = new Date();
    since.setDate(since.getDate() - 7);
    // RLS (scoped read mood) já limita as linhas ao próprio time do chamador
    // (manager_id pra líder, atração pra gerente/direção) — não precisa
    // filtrar de novo aqui.
    const { data: moods } = await context.supabase
      .from("mood_checkins")
      .select("user_id, mood, created_at")
      .gte("created_at", since.toISOString());
    const avg =
      moods && moods.length
        ? moods.reduce((s, m) => s + (m.mood as number), 0) / moods.length
        : 0;
    return { sampleSize: moods?.length ?? 0, avgMood: Math.round(avg * 10) / 10 };
  });
