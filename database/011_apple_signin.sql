-- Apple refresh tokens, encrypted by the server, kept only so account deletion can revoke them.
-- Apply before setting the APPLE_* variables. The service works without this file while Apple login is off.
begin;
create table if not exists public.pinmap_apple_tokens(
 user_id uuid primary key references auth.users(id) on delete cascade,
 token text not null check (char_length(token) between 40 and 4000),
 updated_at timestamptz not null default now()
);
alter table public.pinmap_apple_tokens enable row level security;
revoke all on public.pinmap_apple_tokens from public,anon,authenticated;
grant select,insert,update,delete on public.pinmap_apple_tokens to service_role;

-- Apple says this person withdrew consent or deleted the Apple Account. Forget the token and
-- sign every device out. Anything newer than the event is kept, so a repeated notice is harmless.
create or replace function public.pinmap_apple_revoked(p_sub text,p_at timestamptz) returns boolean
language plpgsql security definer set search_path='' as $$
declare u uuid;
begin
 select user_id into u from auth.identities where provider='apple' and provider_id=p_sub limit 1;
 if u is null then return false; end if;
 delete from public.pinmap_apple_tokens where user_id=u and updated_at<=p_at;
 delete from auth.sessions where user_id=u and created_at<=p_at;
 return true;
end $$;
revoke all on function public.pinmap_apple_revoked(text,timestamptz) from public,anon,authenticated;
grant execute on function public.pinmap_apple_revoked(text,timestamptz) to service_role;
commit;
notify pgrst, 'reload schema';
