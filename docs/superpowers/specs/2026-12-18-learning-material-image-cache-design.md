# Learning Material Image Cache Design

## Goal

Stop full JPG and PNG learning material preview downloads on repeat visits while keeping the current access checks and original image quality.

## Scope

- Apply private HTTP revalidation only to inline JPG and PNG responses from `GET /api/materials/:materialId/file`.
- Keep downloads (`?download=1`), PDFs, video, and Office files under their current `private, no-store` policy.
- Run the existing material authorization and file check before evaluating a conditional request. A student who loses access must receive the existing denial, even with a matching ETag.
- Keep the existing URL, original bytes, MIME type, upload limit, and storage path. Add no dependency or external cache.

## Design

Use the existing `setPrivateImageCache(req, res, version)` helper for inline JPG and PNG. Build the version from the stored filename, file size, and modification time so a changed file gets a different ETag. A matching `If-None-Match` returns `304` with no body after authorization; otherwise the route sends the original image with `Cache-Control: private, no-cache`. Explicit downloads and all other material types keep their current behavior. This improves repeat visits; it does not reduce the first image download.

## Verification

HTTP tests cover a first `200`, matching `304`, changed file `200` with a new ETag, denied access with a matching ETag, missing file, and unchanged policies for download and other file types. The user handles visual checks.
