begin;

-- record_version caches the server's content hash of a saved post so that an
-- unchanged post is not read again. content_rev lets the server reject a hash
-- computed from a row that changed in the meantime.
alter table public.pinmap_saved_content
  add column if not exists content_rev bigint not null default 0,
  add column if not exists record_version text check (pg_catalog.char_length(record_version) <= 64);

create or replace function pinmap_private.bump_content_rev()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- Every content change clears the hash, including backfills that leave updated_at alone.
  if (pg_catalog.to_jsonb(new) - 'record_version' - 'content_rev')
     is distinct from (pg_catalog.to_jsonb(old) - 'record_version' - 'content_rev') then
    new.content_rev := old.content_rev + 1;
    new.record_version := null;
  end if;
  return new;
end;
$$;

revoke all on function pinmap_private.bump_content_rev() from public, anon, authenticated;
drop trigger if exists pinmap_saved_content_bump_rev on public.pinmap_saved_content;
create trigger pinmap_saved_content_bump_rev
  before update on public.pinmap_saved_content
  for each row execute function pinmap_private.bump_content_rev();

notify pgrst, 'reload schema';
commit;
