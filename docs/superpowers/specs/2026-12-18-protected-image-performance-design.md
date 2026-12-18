# Protected Image Performance Design

## Intent

Make uploaded images load faster on repeat page visits and reduce the first download of large images without making them look poor. Keep the current access rules for school and user images.

## Goals

- Unchanged protected images reuse the browser's private copy after a small server check.
- The server checks current access before confirming that a saved image is still valid.
- Pages receive a good quality, appropriately sized display image. Keep the original upload in private storage.
- Existing uploads gain a display image without requiring a database migration or re-upload.
- Image replacement, removal, and access loss never return an obsolete `304` response.

## Scope and constraints

- Cover authenticated avatars, school logos, fetcher photos, and announcement images. Keep the guard's short-lived pickup verification photo response under its current `no-store` policy.
- Keep existing image URLs and page markup. Use the installed `sharp` package and existing private upload directories; add no external cache service or new dependency.
- Preserve PNG transparency where present and avoid upscaling. Use WebP display copies with a high quality setting. Keep original bytes for future full-size use.
- Preserve animated WebP playback by serving its original file instead of a still display copy.
- Do not change authorization, upload size limits, or unrelated API caching. The user will perform visual checks.

## Approaches

1. **HTTP caching only:** Small change that fixes repeat downloads, but first loads still transfer full-size uploads.
2. **Private revalidation plus display copies (chosen):** Fixes repeat downloads and reduces first-load bytes while checking access on every request. Requires a small amount of private storage for the copies.
3. **Time-based private caching plus display copies:** Avoids even the small revisit request, but delayed access checks are a poor fit for protected school images.

## Design

For each protected image, send `Cache-Control: private, no-cache` and an ETag tied to the stored image filename and display format version. On a later request, authenticate and authorize first. If the browser sends a matching `If-None-Match`, return `304` with no image bytes. If the image changed, return `200` with the new display bytes. Missing images and denied access keep their current error behavior.

Create a display copy when an image is uploaded. For older uploads, create the copy on the first authorized request and reuse the private file afterward. Cap avatars, school logos, and fetcher photos at 800 by 800 pixels, and announcements at 1600 by 900 pixels, fitting within those bounds without stretching or cropping. Use WebP quality 88 for photos and announcements and quality 92 for logos. These are starting values; the user's visual review decides whether they need adjustment. Delete a display copy when its source image is deleted. If copy generation fails or its file becomes unusable, return the original rather than breaking the image, and keep the original's content type and a distinct ETag.

## Verification

Automated checks cover initial `200`, unchanged `304`, changed image `200`, denied access despite a matching ETag, missing files, old uploads, dimensions, transparent logos, cleanup, and the original fallback. Verify response byte sizes and headers in code or HTTP tests. The user will inspect image appearance.
