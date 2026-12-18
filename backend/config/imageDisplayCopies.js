const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');

const VALID_NAME = /^[a-f0-9-]{36}\.(png|jpg|webp)$/;
const SIZES = {
  avatar: { width: 800, height: 800, quality: 88 },
  fetcher: { width: 800, height: 800, quality: 88 },
  logo: { width: 800, height: 800, quality: 92 },
  announcement: { width: 1600, height: 900, quality: 88 }
};
const inFlight = new Map();

function displayPath(directory, filename) {
  if (!VALID_NAME.test(filename || '')) throw new Error('Invalid image filename.');
  return path.join(directory, `${path.parse(filename).name}.display-v1.webp`);
}

async function ensureDisplayCopy(directory, filename, kind) {
  const settings = SIZES[kind];
  if (!settings) throw new Error('Invalid image kind.');
  const source = path.join(directory, filename);
  const destination = displayPath(directory, filename);
  await fs.access(source);
  try {
    const existing = await fs.stat(destination);
    if (!existing.isFile()) throw new Error('Display copy is not a file.');
    return destination;
  }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (filename.endsWith('.webp') && (await sharp(await fs.readFile(source)).metadata()).pages > 1) {
    throw new Error('Animated images use their original file.');
  }
  if (!inFlight.has(destination)) {
    const job = (async () => {
      const temporary = `${destination}.${crypto.randomUUID()}.tmp`;
      try {
        await sharp(source).rotate().resize(settings.width, settings.height,
          { fit: 'inside', withoutEnlargement: true }).webp({ quality: settings.quality }).toFile(temporary);
        await fs.rename(temporary, destination);
      } finally {
        await fs.unlink(temporary).catch(() => {});
      }
      return destination;
    })();
    inFlight.set(destination, job);
    job.finally(() => { inFlight.delete(destination); }).catch(() => {});
  }
  return inFlight.get(destination);
}

async function deleteDisplayCopy(directory, filename) {
  const destination = displayPath(directory, filename);
  await inFlight.get(destination)?.catch(() => {});
  await fs.unlink(destination).catch(error => { if (error.code !== 'ENOENT') throw error; });
}

async function selectDisplayImage(directory, filename, kind, originalMime) {
  const source = path.join(directory, filename);
  await fs.access(source);
  try {
    const filePath = await ensureDisplayCopy(directory, filename, kind);
    return { filePath, mimeType: 'image/webp', version: `${filename}:display-v1` };
  } catch (error) {
    if (error.code === 'ENOENT') throw error;
    return { filePath: source, mimeType: originalMime, version: `${filename}:original` };
  }
}

async function readDisplayImage(directory, filename, kind, originalMime) {
  const selected = await selectDisplayImage(directory, filename, kind, originalMime);
  try {
    return { ...selected, bytes: await fs.readFile(selected.filePath) };
  } catch (error) {
    if (selected.filePath === path.join(directory, filename)) throw error;
    const bytes = await fs.readFile(path.join(directory, filename));
    return { filePath: path.join(directory, filename), bytes, mimeType: originalMime,
      version: `${filename}:original` };
  }
}

module.exports = { deleteDisplayCopy, ensureDisplayCopy, readDisplayImage, selectDisplayImage };
