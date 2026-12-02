-- Keep the content title, description, media, account ownership and timestamps intact.
alter table public.pinmap_saved_content add column if not exists ai_summary_title text
  check (char_length(ai_summary_title) <= 80);
notify pgrst, 'reload schema';
