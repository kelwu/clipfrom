-- Cut long silences out of uploaded videos. Off for existing projects so re-renders don't change;
-- the style page turns it on for new ones.
alter table public.ai_generations add column if not exists trim_pauses boolean not null default false;
grant update (trim_pauses) on public.ai_generations to authenticated;
