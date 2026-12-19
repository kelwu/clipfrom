-- Studio: let owners delete files in their own folder of the private `studio` bucket,
-- so deleting a project from the web app can also remove its previews and thumbnails.
-- Uploads still only happen through signed upload URLs issued by the studio-device function.
create policy "studio: owner deletes own folder" on storage.objects for delete to authenticated
  using (bucket_id = 'studio' and (storage.foldername(name))[1] = auth.uid()::text);
