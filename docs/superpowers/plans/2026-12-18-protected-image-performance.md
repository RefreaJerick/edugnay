# Protected Image Performance Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make protected images faster on repeat visits and smaller on first download while preserving good visual quality and current access rules.

**Architecture:** Authenticated image routes use private browser caching with an ETag and recheck access before returning `304`. A shared image helper creates WebP display copies in private storage at upload time or on the first request for an older image. The original stays available as a fallback.

**Tech Stack:** Node.js, Express 5, Sharp, built-in `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-18-protected-image-performance-design.md`

## Global Constraints

- Cover avatars, school logos, fetcher photos, and announcement images; leave the guard's pickup verification photo at `no-store`.
- Keep current URLs, access rules, original uploads, upload limits, and page markup.
- Add no dependency or external cache. Keep display files in existing private upload directories.
- Fit within 800 by 800 pixels for avatars, logos, and fetchers; 1600 by 900 for announcements. Do not upscale or crop. WebP quality 88 for photos and announcements, 92 for logos; preserve transparency.
- On copy failure or for animated WebP, serve the original with its own content type and ETag. The user performs visual checks.

## Review Focus

- Revoked access with a matching ETag must receive the existing denial, not `304` (Task 1).
- A replaced image at the same URL must return new bytes and a new ETag (Task 1).
- Existing images without display copies must generate one when requested (Task 2).
- Transparent PNG logos must keep transparency in the display copy (Task 2).
- A missing or failed display copy must not break an otherwise valid image (Task 3).

---

### Task 1: Private HTTP revalidation

**Files:**
- Create: `backend/utils/privateImageCache.js`
- Modify: `backend/controllers/avatarsController.js`, `backend/controllers/schoolsController.js`, `backend/controllers/fetchersController.js`, `backend/controllers/announcementsController.js`
- Test: `backend/tests/avatar-endpoints.test.js`, `backend/tests/school-logo-endpoint.test.js`, `backend/tests/announcement-images.test.js`, `backend/tests/fetcher-avatar-access.test.js`

**Interfaces:**
- Produces: `setPrivateImageCache(req, res, version: string): boolean`; sets `Cache-Control: private, no-cache` and a quoted ETag, then returns whether Express considers the request fresh. `version` comes from the authorized record's stored image filename; never from the request's `v` query parameter.

- [ ] **Step 1: Write failing tests** for `200` with cache headers, matching `If-None-Match` returning empty `304`, replacement at the same URL returning `200` with a new ETag, and revoked access returning the existing denial even with a matching ETag. Cover all four image routes and keep missing-file checks.
- [ ] **Step 2: Run the focused tests.** `cd backend; node --test tests/avatar-endpoints.test.js tests/school-logo-endpoint.test.js tests/announcement-images.test.js tests/fetcher-avatar-access.test.js`. Expect the new assertions to fail.
- [ ] **Step 3: Implement `setPrivateImageCache(req, res, version)`** and call it after each route's current authorization and image-existence checks. Return `res.status(304).end()` for a matching `If-None-Match`; otherwise send the image. In the announcement stream route, make the conditional decision before opening the stream. Match weak and multiple ETags. A conditional request with `Cache-Control: no-cache` can still receive `304` after validation.
- [ ] **Step 4: Run the focused tests.** Expect all tests to pass.
- [ ] **Step 5: Commit only this task's files** with `fix(images): revalidate protected images` when implementation is authorized.

### Task 2: Good quality display copies

**Files:**
- Create: `backend/config/imageDisplayCopies.js`, `backend/tests/image-display-copies.test.js`
- Modify: `backend/config/avatars.js`, `backend/config/schoolLogos.js`, `backend/config/announcementImages.js`, `backend/controllers/schoolsController.js`
- Test: `backend/tests/avatars.test.js`, `backend/tests/school-logos.test.js`, `backend/tests/announcement-images.test.js`, `backend/tests/fetchers-phase2.test.js`

**Interfaces:**
- Produces: `ensureDisplayCopy(directory: string, filename: string, kind: 'avatar'|'logo'|'fetcher'|'announcement'): Promise<string>` returning the private display file path; `deleteDisplayCopy(directory: string, filename: string): Promise<void>`. The display filename includes a format version so later encoding changes cannot reuse an old copy.

- [ ] **Step 1: Write failing tests** using temporary directories and real image fixtures. Check the bounds and no upscaling, WebP output, PNG transparency, an existing source with no copy, a second request reusing the copy, and removal of both copy and source. Include a large image whose display copy is smaller in bytes.
- [ ] **Step 2: Run `cd backend; node --test tests/image-display-copies.test.js`.** Expect failure because the helper does not exist.
- [ ] **Step 3: Implement the helper** with Sharp quality 88 or 92 by kind, `fit: 'inside'`, `withoutEnlargement: true`, and one private `.display-v1.webp` file per source. Generate safely when simultaneous requests ask for the same old image. Create copies at upload time after the original is saved, without making a copy failure reject an otherwise valid upload. `saveAvatar` and `deleteAvatar` cover fetcher photos too. Update the direct logo deletion and rollback paths in `schoolsController.js` to remove copies.
- [ ] **Step 4: Run `cd backend; node --test tests/image-display-copies.test.js tests/avatars.test.js tests/school-logos.test.js tests/announcement-images.test.js tests/fetchers-phase2.test.js`.** Expect all to pass; fix any cleanup or upload rollback issue found.
- [ ] **Step 5: Commit only this task's files** with `perf(images): create display copies for uploads` when implementation is authorized.

### Task 3: Serve display copies and verify the flow

**Files:**
- Modify: `backend/controllers/avatarsController.js`, `backend/controllers/schoolsController.js`, `backend/controllers/fetchersController.js`, `backend/controllers/announcementsController.js`, `backend/utils/privateImageCache.js`
- Test: the four focused image route tests from Task 1 and `backend/tests/image-display-copies.test.js`

**Interfaces:**
- Consumes: `ensureDisplayCopy`, `deleteDisplayCopy`, and `setPrivateImageCache` from Tasks 1 and 2.

- [ ] **Step 1: Write failing route tests** that an old upload gets a display copy and WebP `200`, a later matching ETag gets `304`, and a failed copy generation falls back to the original with its original MIME type and distinct ETag. Check that access is denied before copy generation and that a missing source returns the current `404`.
- [ ] **Step 2: Run the focused image tests.** Expect the new cases to fail.
- [ ] **Step 3: Update each GET route** to select or create the display copy only after authorization. Use the selected representation's filename and format version for the ETag. Keep original-file fallback, `nosniff`, and current cross-origin headers. Preserve the announcement stream's error handling.
- [ ] **Step 4: Run `cd backend; node --test tests/avatar-endpoints.test.js tests/school-logo-endpoint.test.js tests/announcement-images.test.js tests/fetcher-avatar-access.test.js tests/image-display-copies.test.js`.** Expect all to pass. Then run `cd backend; node --test tests/*.test.js` and `git diff --check`; resolve relevant failures.
- [ ] **Step 5: Commit only this task's files** with `perf(images): serve cached display copies` when implementation is authorized. Ask the user to check the appearance of avatars, logos, fetcher photos, and announcement images.
