# Learning Material Image Cache Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let browsers reuse unchanged JPG and PNG learning material previews after a small access-checked request.

**Architecture:** The material file route already checks whether the current user may open the file. After that check and a file stat, inline images use the existing private image cache helper to return either `304` or the original bytes. Other material responses keep their current cache policy.

**Tech Stack:** Node.js, Express 5, built-in `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-18-learning-material-image-cache-design.md`

## Global Constraints

- Cache only inline JPG and PNG responses from `GET /api/materials/:materialId/file`.
- Keep `?download=1`, PDF, video, and Office responses at `private, no-store`.
- Authorize and check file existence before returning `304`; keep original image bytes and MIME type.
- Keep current URLs and upload limits; add no dependency or external cache. The user performs visual checks.
- Work on `main`; leave commits and pushes to the user. Preserve existing uncommitted work.

## Review Focus

- A student who loses enrollment must get the existing denial with a matching ETag (Task 1 test).
- A material changed from published to draft must not return `304` to a student (Task 1 test).
- A file replaced at the same stored name must get a new ETag (Task 1 test).
- An explicit JPG or PNG download must still send the original as an attachment with `no-store` (Task 1 test).
- A missing image must return the existing `404`, even with `If-None-Match` (Task 1 test).

---

### Task 1: Revalidate inline learning material images

**Files:**
- Modify: `backend/controllers/materialsController.js`
- Test: `backend/tests/materials.test.js`

**Interfaces:**
- Consumes: `setPrivateImageCache(req, res, version: string): boolean` from `backend/utils/privateImageCache.js`. It sets `Cache-Control: private, no-cache` and `ETag`, and returns whether the request's validator matches.
- Produces: No new public interface. `openMaterial(req, res, next)` continues to serve the existing route.

- [ ] **Step 1: Write failing HTTP tests in `backend/tests/materials.test.js`.** For both JPG and PNG, assert first inline request is `200` with the original MIME, bytes, `private, no-cache`, and ETag; the same request with `If-None-Match` is empty `304`; changing the file size at the same stored name gives `200` and a different ETag. Assert enrollment loss and draft status return the existing `404` with that header. Assert a missing file remains `404`, and `?download=1` remains an attachment with `private, no-store`.
- [ ] **Step 2: Run `cd backend; node --test tests/materials.test.js`.** Expect the new image cache assertions to fail before implementation.
- [ ] **Step 3: Update `openMaterial(req, res, next)` in `backend/controllers/materialsController.js`.** After `findMaterial` and `stat`, for inline `jpg` or `png` only, call `setPrivateImageCache(req, res, `${material.storedFileName}:${stats.size}:${stats.mtimeMs}:original`)`; return `res.status(304).end()` on a match. Keep the original `sendFile` path and image headers on `200`. Keep the existing `private, no-store` header for downloads and non-image types.
- [ ] **Step 4: Run `cd backend; node --test tests/materials.test.js tests/student-materials-page.test.js`.** Expect all tests to pass. Confirm PDF, Office, and video assertions still pass, including byte ranges.
- [ ] **Step 5: Run `git diff --check` and review the focused diff.** Confirm no authorization path, URL, or non-image response was changed. Leave the changes uncommitted for the user.
