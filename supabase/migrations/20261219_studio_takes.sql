-- Studio: voiceover takes recorded in the browser.
-- The web app uploads a take to <owner>/<project_id>/takes/take-YYYYMMDD-HHMMSS.<webm|m4a|ogg>;
-- the PC fetches it through studio-device (action take_url) and places it on the edit.

-- 1) the bucket also accepts the audio types browsers record (Chrome/Firefox: webm/ogg, Safari: mp4)
update storage.buckets
set allowed_mime_types = array['video/mp4', 'image/jpeg', 'application/json', 'audio/webm', 'audio/mp4', 'audio/ogg']
where id = 'studio';

-- 2) owners may upload takes, only into the takes folder of a project they own, with a take file name.
--    Write objects.name: inside the subquery a bare `name` would mean studio_projects.name.
create policy "studio: owner uploads takes" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'studio'
    and (storage.foldername(objects.name))[1] = auth.uid()::text
    and (storage.foldername(objects.name))[3] = 'takes'
    and array_length(storage.foldername(objects.name), 1) = 3
    and storage.filename(objects.name) ~ '^take-\d{8}-\d{6}\.(webm|m4a|ogg)$'
    and exists (
      select 1 from public.studio_projects p
      where p.id::text = (storage.foldername(objects.name))[2] and p.owner = auth.uid()
    )
  );
