const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const sharp = require('sharp');

const imageDirectory = path.join(__dirname, '../../assets/images/onboarding');
const script = fs.readFileSync(path.join(__dirname, '../../assets/js/onboarding/school-onboarding.js'), 'utf8');
const screenshots = [
  ['class-management', 'School Management preview'],
  ['teacher-attendance', 'Teaching Tools preview'],
  ['fetcher-pickup', 'Fetcher Pickup preview'],
  ['parent-narrative-report', 'Student Progress preview'],
  ['ai-report-review', 'AI Reports preview'],
  ['sf-templates', 'School Forms preview']
];

test('onboarding renders smaller WebP sources with the original PNG fallbacks', () => {
  const track = { innerHTML: '' };
  const context = {
    window: { EDUGNAY_CONFIG: { grades: [] }, matchMedia: () => ({ matches: false }) },
    document: { getElementById: () => track }
  };
  const rendererSource = script.slice(0, script.indexOf('function renderOnboardingFeatureIndicators()'));
  vm.runInNewContext(`${rendererSource}\nrenderOnboardingFeaturePreviews()`, context);
  const pictures = [...track.innerHTML.matchAll(/<picture>([\s\S]*?)<\/picture>/g)].map(match => match[1]);
  assert.equal(pictures.length, 6);
  for (const [name, label] of screenshots) {
    const picture = pictures.find(html => html.includes(`/onboarding/${name}.png`));
    assert.ok(picture, `Missing PNG fallback for ${name}`);
    assert.match(picture, new RegExp(`<source[^>]+type="image/webp"[^>]+srcset="\\.\\.\\/\\.\\.\\/assets\\/images\\/onboarding\\/${name}\\.webp"`));
    assert.match(picture, new RegExp(`<img[^>]+src="\\.\\.\\/\\.\\.\\/assets\\/images\\/onboarding\\/${name}\\.png"`));
    assert.match(picture, /class="onboarding-showcase-preview-image"/);
    assert.match(picture, /decoding="async"/);
    const expectedAlt = name === 'fetcher-pickup'
      ? 'Guard pickup verification screen beside a sample Fetcher ID card'
      : `${label} screenshot`;
    assert.ok(picture.includes(`alt="${expectedAlt}"`), `Wrong alternate text for ${name}`);
  }
});

for (const [name] of screenshots) {
  test(`${name} WebP keeps its screenshot dimensions and saves download bytes`, async () => {
    const pngPath = path.join(imageDirectory, `${name}.png`);
    const webpPath = path.join(imageDirectory, `${name}.webp`);
    assert.ok(fs.existsSync(pngPath));
    assert.ok(fs.existsSync(webpPath), `Missing WebP screenshot: ${name}`);
    const [png, webp] = await Promise.all([sharp(pngPath).metadata(), sharp(webpPath).metadata()]);
    assert.equal(webp.format, 'webp');
    assert.deepEqual([png.width, png.height], [1920, 1440]);
    assert.deepEqual([webp.width, webp.height], [1920, 1440]);
    assert.ok(fs.statSync(webpPath).size < fs.statSync(pngPath).size,
      `${name}.webp should be smaller than its PNG fallback`);
  });
}
