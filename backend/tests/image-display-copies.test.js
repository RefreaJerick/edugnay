const assert = require('node:assert/strict');
const { after, test } = require('node:test');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');

const directory = fsSync.mkdtempSync(path.join(os.tmpdir(), 'academix-display-copies-'));
const avatarDirectory = path.join(directory, 'uploaded-avatars');
const logoDirectory = path.join(directory, 'uploaded-logos');
const announcementDirectory = path.join(directory, 'uploaded-announcements');
process.env.AVATAR_DIRECTORY = avatarDirectory;
process.env.SCHOOL_LOGO_DIRECTORY = logoDirectory;
process.env.ANNOUNCEMENT_IMAGE_DIRECTORY = announcementDirectory;
after(async () => {
  assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
  await fs.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

async function source(name, width, height, background) {
  const bytes = await sharp({ create: { width, height, channels: 4, background } }).png().toBuffer();
  await fs.writeFile(path.join(directory, name), bytes);
  return bytes;
}

test('an existing large announcement gains a smaller display copy without changing its original', async () => {
  const name = '123e4567-e89b-12d3-a456-426614174011.png';
  const original = await source(name, 2400, 1350, '#cf2424');
  const { ensureDisplayCopy } = require('../config/imageDisplayCopies');
  const displayPath = await ensureDisplayCopy(directory, name, 'announcement');
  const copy = await fs.readFile(displayPath);
  const metadata = await sharp(copy).metadata();
  assert.equal(metadata.format, 'webp');
  assert.equal(metadata.width, 1600);
  assert.equal(metadata.height, 900);
  assert.ok(copy.length < original.length);
  assert.deepEqual(await fs.readFile(path.join(directory, name)), original);
  assert.equal(await ensureDisplayCopy(directory, name, 'announcement'), displayPath);
});

test('small avatars are not enlarged', async () => {
  const name = '123e4567-e89b-12d3-a456-426614174012.png';
  await source(name, 400, 300, '#244acf');
  const { ensureDisplayCopy } = require('../config/imageDisplayCopies');
  const metadata = await sharp(await ensureDisplayCopy(directory, name, 'avatar')).metadata();
  assert.equal(metadata.width, 400);
  assert.equal(metadata.height, 300);
});

test('transparent school logos stay transparent', async () => {
  const name = '123e4567-e89b-12d3-a456-426614174013.png';
  await source(name, 1200, 600, { r: 0, g: 0, b: 0, alpha: 0 });
  const { ensureDisplayCopy } = require('../config/imageDisplayCopies');
  const image = sharp(await fs.readFile(await ensureDisplayCopy(directory, name, 'logo')));
  const metadata = await image.metadata();
  assert.equal(metadata.width, 800);
  assert.equal(metadata.height, 400);
  assert.equal(metadata.hasAlpha, true);
  const pixel = await image.extract({ left: 0, top: 0, width: 1, height: 1 }).raw().toBuffer();
  assert.equal(pixel[3], 0);
});

test('concurrent requests reuse one complete display copy', async () => {
  const name = '123e4567-e89b-12d3-a456-426614174014.png';
  await source(name, 1200, 1200, '#e04560');
  const { ensureDisplayCopy } = require('../config/imageDisplayCopies');
  const paths = await Promise.all(Array.from({ length: 4 }, () => ensureDisplayCopy(directory, name, 'fetcher')));
  assert.equal(new Set(paths).size, 1);
  const metadata = await sharp(await fs.readFile(paths[0])).metadata();
  assert.equal(metadata.format, 'webp');
  assert.equal(metadata.width, 800);
  assert.equal(metadata.height, 800);
});

test('deleting a source also removes its display copy', async () => {
  const { saveAvatar, deleteAvatar } = require('../config/avatars');
  const { ensureDisplayCopy } = require('../config/imageDisplayCopies');
  const bytes = await sharp({ create: { width: 900, height: 900, channels: 4,
    background: '#2477cf' } }).png().toBuffer();
  const savedName = await saveAvatar({ mimetype: 'image/png', buffer: bytes });
  const displayPath = await ensureDisplayCopy(avatarDirectory, savedName, 'avatar');
  await deleteAvatar(savedName);
  await assert.rejects(fs.access(path.join(avatarDirectory, savedName)), { code: 'ENOENT' });
  await assert.rejects(fs.access(displayPath), { code: 'ENOENT' });
});

test('new avatar, logo, and announcement uploads have display copies immediately', async () => {
  const { saveAvatar } = require('../config/avatars');
  const { saveSchoolLogo } = require('../config/schoolLogos');
  const { saveAnnouncementImage } = require('../config/announcementImages');
  const bytes = await sharp({ create: { width: 1200, height: 900, channels: 4,
    background: '#243acf' } }).png().toBuffer();
  for (const item of [
    { directory: avatarDirectory, save: saveAvatar, kind: 'avatar' },
    { directory: logoDirectory, save: saveSchoolLogo, kind: 'logo' },
    { directory: announcementDirectory, save: saveAnnouncementImage, kind: 'announcement' }
  ]) {
    const filename = await item.save({ mimetype: 'image/png', buffer: bytes });
    const copies = (await fs.readdir(item.directory)).filter(name => name !== filename);
    assert.equal(copies.length, 1);
    const metadata = await sharp(await fs.readFile(path.join(item.directory, copies[0]))).metadata();
    assert.equal(metadata.format, 'webp');
  }
});

test('an unusable display path falls back to the valid original', async () => {
  const name = '123e4567-e89b-12d3-a456-426614174016.png';
  const original = await source(name, 32, 32, '#2456cf');
  await fs.mkdir(path.join(directory, '123e4567-e89b-12d3-a456-426614174016.display-v1.webp'));
  const { readDisplayImage } = require('../config/imageDisplayCopies');
  const selected = await readDisplayImage(directory, name, 'avatar', 'image/png');
  assert.equal(selected.mimeType, 'image/png');
  assert.deepEqual(selected.bytes, original);
  assert.match(selected.version, /:original$/);
});

test('animated WebP uploads keep their moving original', async () => {
  const name = '123e4567-e89b-12d3-a456-426614174017.webp';
  const red = await sharp({ create: { width: 8, height: 8, channels: 4,
    background: '#cf2424' } }).png().toBuffer();
  const blue = await sharp({ create: { width: 8, height: 8, channels: 4,
    background: '#2456cf' } }).png().toBuffer();
  const animation = await sharp([red, blue], { join: { animated: true } })
    .webp({ delay: [100, 100], loop: 0 }).toBuffer();
  await fs.writeFile(path.join(directory, name), animation);
  const { selectDisplayImage } = require('../config/imageDisplayCopies');
  const selected = await selectDisplayImage(directory, name, 'announcement', 'image/webp');
  assert.equal(selected.filePath, path.join(directory, name));
  assert.match(selected.version, /:original$/);
  assert.equal((await sharp(await fs.readFile(selected.filePath)).metadata()).pages, 2);
});
