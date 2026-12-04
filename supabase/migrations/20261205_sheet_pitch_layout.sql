-- Drill sheets: optional pitch-setup picture for a session (shown on the cover page)
alter table public.drill_sheets
  add column if not exists layout_img text not null default '',
  add column if not exists layout_drill_id uuid references public.drills(id) on delete set null;
