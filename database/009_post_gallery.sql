-- Preserve existing records; only server writers may populate this column.
alter table public.pinmap_saved_content add column if not exists gallery_images jsonb not null default '[]'::jsonb check (jsonb_typeof(gallery_images) = 'array' and jsonb_array_length(gallery_images) <= 20 and octet_length(gallery_images::text) <= 610000);
notify pgrst, 'reload schema';
