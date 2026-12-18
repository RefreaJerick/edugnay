# Onboarding Screenshot Size Design

## Goal

Reduce the first download of the six onboarding feature screenshots while keeping their text and UI details clear.

## Scope

- Cover the six 1920 by 1440 PNG screenshots in `assets/images/onboarding` used by `assets/js/onboarding/school-onboarding.js`.
- Keep the PNG files as browser fallbacks. Add WebP versions from the same source images, without resizing, cropping, or changing the page layout.
- Use the installed Sharp package; add no dependency or image service.
- Leave static asset HTTP caching as configured today. The new WebP files use new URLs so they do not conflict with old cached PNGs.

## Design

Encode each screenshot as WebP at quality 90, preserving its 1920 by 1440 dimensions. Render each feature screenshot with a WebP `<source>` and its current PNG `<img>` fallback. The browser downloads one supported format per screenshot. Keep the existing alternate text and async decoding. If any WebP file is not smaller than its source PNG, keep that screenshot on PNG only rather than shipping a larger download.

## Verification

Automated checks confirm that every referenced WebP exists, has the same dimensions as its PNG, is smaller in bytes, and has a working PNG fallback. Run existing onboarding UI tests. The user judges screenshot sharpness in the browser.
