-- Pausa de 2 dias no envio de elogios pra quem insiste em frase pronta.
-- kudos_strikes: tentativas barradas (sem o texto, só o motivo).
-- kudos_pauses: pausas; o admin pode liberar antes (released_at).
-- Só o servidor lê/escreve (service role).

create table if not exists public.kudos_strikes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  to_user uuid not null,
  reason text not null check (reason in ('ready_made', 'too_fast')),
  created_at timestamptz not null default now()
);
create index if not exists kudos_strikes_user_idx on public.kudos_strikes (user_id, created_at desc);

create table if not exists public.kudos_pauses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  paused_until timestamptz not null,
  released_at timestamptz,
  released_by uuid,
  created_at timestamptz not null default now()
);
create index if not exists kudos_pauses_user_idx on public.kudos_pauses (user_id, paused_until desc);

alter table public.kudos_strikes enable row level security;
alter table public.kudos_pauses enable row level security;
revoke all on public.kudos_strikes from anon, authenticated;
revoke all on public.kudos_pauses from anon, authenticated;
grant all on public.kudos_strikes to service_role;
grant all on public.kudos_pauses to service_role;
