const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const sharp = require('sharp');

const root = fsSync.mkdtempSync(path.join(os.tmpdir(), 'academix-image-performance-'));
const avatarDirectory = path.join(root, 'avatars');
const logoDirectory = path.join(root, 'logos');
const announcementDirectory = path.join(root, 'announcements');
process.env.AVATAR_DIRECTORY = avatarDirectory;
process.env.SCHOOL_LOGO_DIRECTORY = logoDirectory;
process.env.ANNOUNCEMENT_IMAGE_DIRECTORY = announcementDirectory;

const databaseModule = require('../config/database');

const names = {
  avatar: ['123e4567-e89b-12d3-a456-426614174001.png', '123e4567-e89b-12d3-a456-426614174002.png'],
  logo: ['123e4567-e89b-12d3-a456-426614174003.png', '123e4567-e89b-12d3-a456-426614174004.png'],
  fetcher: ['123e4567-e89b-12d3-a456-426614174005.png', '123e4567-e89b-12d3-a456-426614174006.png'],
  announcement: ['123e4567-e89b-12d3-a456-426614174007.png', '123e4567-e89b-12d3-a456-426614174008.png']
};
const state = { selected: 0, revoked: false, user: null };
const cases = [
  { kind: 'avatar', url: '/users/20/avatar', directory: avatarDirectory,
    user: { id: 20, schoolId: 2, role: 'student' } },
  { kind: 'logo', url: '/schools/2/logo', directory: logoDirectory,
    user: { id: 3, schoolId: 2, role: 'school_admin' } },
  { kind: 'fetcher', url: '/fetchers/30/photo', directory: avatarDirectory,
    user: { id: 40, schoolId: 2, role: 'parent' } },
  { kind: 'announcement', url: '/announcements/50/image', directory: announcementDirectory,
    user: { id: 20, schoolId: 2, role: 'student' } }
];

databaseModule.getDatabase = () => ({
  async execute(sql) {
    if (sql.includes('FROM users WHERE id = ? LIMIT 1')) {
      return [[state.revoked ? null : { id: 20, schoolId: 2, role: 'student', avatarFilename: names.avatar[state.selected] }].filter(Boolean)];
    }
    if (sql.includes('FROM schools LEFT JOIN school_settings')) {
      return [[state.revoked ? null : { id: 2, name: 'School', logoPath: names.logo[state.selected] }].filter(Boolean)];
    }
    if (sql.includes('FROM fetchers WHERE id = ? AND school_id = ?')) {
      return [[{ parentId: state.revoked ? 99 : 40, photoFilename: names.fetcher[state.selected] }]];
    }
    if (sql.includes('FROM announcements') && sql.includes('image_path AS imagePath')) {
      return [[state.revoked ? null : { imagePath: names.announcement[state.selected] }].filter(Boolean)];
    }
    throw new Error(`Unexpected image query: ${sql}`);
  }
});

const { getAvatar } = require('../controllers/avatarsController');
const { getSchoolLogo } = require('../controllers/schoolsController');
const { getPhoto } = require('../controllers/fetchersController');
const { getAnnouncementImage } = require('../controllers/announcementsController');

const app = express();
app.use((req, res, next) => { req.user = state.user; next(); });
app.get('/users/:userId/avatar', getAvatar);
app.get('/schools/:schoolId/logo', getSchoolLogo);
app.get('/fetchers/:fetcherId/photo', getPhoto);
app.get('/announcements/:announcementId/image', getAnnouncementImage);
app.use((error, req, res, next) => { res.status(error.status || 500).send(error.message); });
let server;
let baseUrl;

before(async () => {
  await Promise.all([avatarDirectory, logoDirectory, announcementDirectory].map(dir => fs.mkdir(dir)));
  for (const item of cases) {
    for (const [index, filename] of names[item.kind].entries()) {
      const color = index === 0 ? '#cf2424' : '#2456cf';
      const png = await sharp({ create: { width: 32, height: 32, channels: 4,
        background: color } }).png().toBuffer();
      await fs.writeFile(path.join(item.directory, filename), png);
    }
  }
  server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
  await fs.rm(root, { recursive: true, force: true });
});

for (const item of cases) {
  test(`${item.kind} reuses saved bytes only after a private access-checked validation`, async () => {
    state.selected = 0;
    state.revoked = false;
    state.user = item.user;
    const first = await fetch(`${baseUrl}${item.url}`);
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('cache-control'), 'private, no-cache');
    const etag = first.headers.get('etag');
    assert.ok(etag);
    const firstBytes = Buffer.from(await first.arrayBuffer());
    assert.ok(firstBytes.length > 0);

    const unchanged = await fetch(`${baseUrl}${item.url}`, { headers: { 'If-None-Match': etag } });
    assert.equal(unchanged.status, 304);
    assert.equal(unchanged.headers.get('cache-control'), 'private, no-cache');
    assert.equal(unchanged.headers.get('etag'), etag);
    assert.equal((await unchanged.arrayBuffer()).byteLength, 0);

    state.selected = 1;
    const replaced = await fetch(`${baseUrl}${item.url}`, { headers: { 'If-None-Match': etag } });
    assert.equal(replaced.status, 200);
    assert.notEqual(replaced.headers.get('etag'), etag);
    assert.notDeepEqual(Buffer.from(await replaced.arrayBuffer()), firstBytes);

    state.revoked = true;
    const denied = await fetch(`${baseUrl}${item.url}`, { headers: { 'If-None-Match': replaced.headers.get('etag') } });
    assert.notEqual(denied.status, 304);
    assert.ok([403, 404].includes(denied.status));
  });

  test(`${item.kind} serves a WebP display image for an existing upload`, async () => {
    state.selected = 1;
    state.revoked = false;
    state.user = item.user;
    const response = await fetch(`${baseUrl}${item.url}`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^image\/webp/);
    const metadata = await sharp(Buffer.from(await response.arrayBuffer())).metadata();
    assert.equal(metadata.format, 'webp');
    assert.equal(metadata.width, 32);
    assert.equal(metadata.height, 32);
  });
}

test('a missing original image returns not found even with a matching validator', async () => {
  const item = cases[0];
  state.selected = 1;
  state.revoked = false;
  state.user = item.user;
  const response = await fetch(`${baseUrl}${item.url}`);
  const etag = response.headers.get('etag');
  await fs.unlink(path.join(item.directory, names.avatar[1]));
  const missing = await fetch(`${baseUrl}${item.url}`, { headers: { 'If-None-Match': etag } });
  assert.equal(missing.status, 404);
});

test('an invalid display source falls back to the original image with its MIME type', async () => {
  const item = cases[0];
  state.selected = 0;
  state.revoked = false;
  state.user = item.user;
  const original = Buffer.from('invalid image bytes that Sharp cannot decode');
  names.avatar[0] = '123e4567-e89b-12d3-a456-426614174009.png';
  await fs.writeFile(path.join(item.directory, names.avatar[0]), original);
  const response = await fetch(`${baseUrl}${item.url}`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^image\/png/);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), original);
  assert.equal(response.headers.get('cache-control'), 'private, no-cache');
});
