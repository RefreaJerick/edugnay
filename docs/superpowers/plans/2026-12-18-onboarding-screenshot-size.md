# Onboarding Screenshot Size Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reduce the first download of six onboarding screenshots while keeping their details clear.

**Architecture:** Store WebP versions beside the current PNG screenshots. The onboarding page uses a WebP source with the PNG as fallback, so supported browsers receive the smaller file while other browsers still show the current image.

**Tech Stack:** Node.js, Sharp, browser `<picture>`, built-in `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-18-onboarding-image-size-design.md`

## Global Constraints

- Cover all six 1920 by 1440 PNG screenshots in `assets/images/onboarding`.
- Keep PNG fallbacks, original dimensions, alternate text, async decoding, and current layout.
- Use Sharp quality 90 with no crop or resize; include a WebP only when it is smaller than its PNG.
- Add no dependency or image service. The user performs visual checks.
- Work on `main`; leave commits and pushes to the user. Preserve existing uncommitted work.

## Review Focus

- One missing WebP path must be caught before the page ships (Task 1 test).
- A screenshot that encodes larger than PNG must remain PNG-only (Task 1 test).
- Each WebP must retain the source's 1920 by 1440 dimensions (Task 1 test).
- Every feature must retain the correct PNG fallback and alternate text (Task 1 test).
- The browser must select one format per feature rather than download both (Task 1 markup check; user visual/network check).

---

### Task 1: Add smaller onboarding screenshot files and references

**Files:**
- Create: `assets/images/onboarding/class-management.webp`, `teacher-attendance.webp`, `fetcher-pickup.webp`, `parent-narrative-report.webp`, `ai-report-review.webp`, `sf-templates.webp`
- Modify: `assets/js/onboarding/school-onboarding.js`
- Create: `backend/tests/onboarding-image-size.test.js`

**Interfaces:**
- Produces: Each `ONBOARDING_FEATURES` entry keeps its current `imageSrc` PNG fallback and gains `imageWebpSrc: string` for the matching `.webp` file when that file is smaller. `renderOnboardingFeaturePreviews()` emits `<picture><source type="image/webp" srcset="..."><img ...></picture>` for these entries.

- [ ] **Step 1: Write failing tests.** In `backend/tests/onboarding-image-size.test.js`, run the real preview renderer and assert each feature emits a `<picture>` WebP source with its correct PNG fallback and alternate text. Check all six WebP files exist, Sharp reports the same dimensions, and each is smaller in bytes than its PNG. Keep the existing onboarding UI tests as regressions.
- [ ] **Step 2: Run `cd backend; node --test tests/onboarding-image-size.test.js tests/school-registration-ui.test.js`.** Expect failures for the missing WebP files and markup.
- [ ] **Step 3: Generate the six WebP files with the installed Sharp package.** For each `assets/images/onboarding/<name>.png`, run `sharp(source).webp({ quality: 90, effort: 6 }).toFile(destination)` from `backend`. Verify the result is smaller than the PNG; if a specific result is larger, leave that feature PNG-only and adjust its test and `imageWebpSrc` accordingly.
- [ ] **Step 4: Update `assets/js/onboarding/school-onboarding.js`.** Add matching `imageWebpSrc` paths for the smaller files and render a `<picture>` WebP source around the existing PNG `<img>`. Keep `alt`, `decoding="async"`, CSS class, and all feature copy unchanged.
- [ ] **Step 5: Run `cd backend; node --test tests/onboarding-image-size.test.js tests/school-registration-ui.test.js tests/onboarding-term-copy.test.js`.** Expect all tests to pass. Record the six before and after byte sizes and total saved.
- [ ] **Step 6: Run `git diff --check` and review the focused diff.** Confirm all six fallbacks resolve, no page layout rule changed, and no generated file is larger. Leave the changes uncommitted for the user.
