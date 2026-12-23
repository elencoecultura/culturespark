import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

async function assertAdmin(supabase: any, userId: string) {
  const { data } = await supabase.rpc("has_role", { _user_id: userId, _role: "admin" });
  if (!data) throw new Error("Apenas admin");
}

/** A própria pessoa: meu envio está pausado até quando? */
export const getMyKudosPause = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { activeKudosPause } = await import("@/lib/kudos-guard.server");
    return { pausedUntil: await activeKudosPause(context.userId) };
  });

/** Admin: pausas ativas agora. */
export const listKudosPauses = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin
      .from("kudos_pauses")
      .select("id, user_id, paused_until, created_at")
      .is("released_at", null)
      .gt("paused_until", new Date().toISOString())
      .order("created_at", { ascending: false });
    if (error) return { setupMissing: true as const, pauses: [] };
    const ids = [...new Set((data ?? []).map((p) => p.user_id))];
    const { data: people } = ids.length
      ? await supabaseAdmin.from("profiles").select("id, full_name").in("id", ids)
      : { data: [] as Array<{ id: string; full_name: string }> };
    const names = new Map((people ?? []).map((p) => [p.id, p.full_name]));
    return {
      setupMissing: false as const,
      pauses: (data ?? []).map((p) => ({ ...p, name: names.get(p.user_id) ?? "—" })),
    };
  });

export const releaseKudosPause = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin
      .from("kudos_pauses")
      .update({ released_at: new Date().toISOString(), released_by: context.userId })
      .eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });
