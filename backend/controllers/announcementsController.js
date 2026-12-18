const { getDatabase } = require('../config/database');
const { writeAuditLog } = require('../utils/auditLog');
const { wakeAnnouncementEmailWorker } = require('../workers/announcementEmailWorker');
const { deleteAnnouncementImage, imageDirectory, saveAnnouncementImage } = require('../config/announcementImages');
const fs = require('fs');
const path = require('path');
const { setPrivateImageCache } = require('../utils/privateImageCache');
const { selectDisplayImage } = require('../config/imageDisplayCopies');

const ANNOUNCEMENT_STATUSES = new Set(['draft', 'scheduled', 'published']);
const ANNOUNCEMENT_PRIORITIES = new Set(['normal', 'high', 'event']);
const AUDIENCE_TYPES = new Set(['all', 'school_admin', 'teacher', 'student', 'parent', 'section']);

function createError(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function parseId(value, label) {
  if (!/^\d+$/.test(String(value ?? ''))) throw createError(`Invalid ${label}.`);
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) throw createError(`Invalid ${label}.`);
  return id;
}

function text(value, maximum, label, required = false) {
  if (value === undefined || value === null) {
    if (required) throw createError(`${label} is required.`);
    return null;
  }
  const result = String(value).trim();
  if (required && !result) throw createError(`${label} is required.`);
  if (result.length > maximum) throw createError(`${label} is too long.`);
  return result || null;
}

function normalizeAudienceType(value) {
  const aliases = { teachers: 'teacher', students: 'student', parents: 'parent', admins: 'school_admin' };
  const type = aliases[String(value || '').trim().toLowerCase()] || String(value || '').trim().toLowerCase();
  if (!AUDIENCE_TYPES.has(type)) throw createError('Announcement audience is invalid.');
  return type;
}

function normalizeAudiences(value) {
  if (typeof value === 'string' && value.trim().startsWith('[')) {
    try { value = JSON.parse(value); } catch { throw createError('Announcement audiences are invalid.'); }
  }
  const source = Array.isArray(value) ? value : [value || 'all'];
  if (!source.length || source.length > 20) throw createError('Provide at least one announcement audience.');
  const entries = source.map(item => {
    const values = typeof item === 'object' && item !== null ? item : { type: item };
    const type = normalizeAudienceType(values.type || values.audience);
    const sectionId = type === 'section' ? parseId(values.sectionId, 'section ID') : null;
    return { type, sectionId };
  });
  const keys = new Set();
  entries.forEach(entry => {
    const key = `${entry.type}:${entry.sectionId || ''}`;
    if (keys.has(key)) throw createError('Announcement audiences must not be duplicated.');
    keys.add(key);
  });
  return entries;
}

function scheduledTime(value, status) {
  if (status !== 'scheduled') {
    if (value) throw createError('Only scheduled announcements can have a publication time.');
    return null;
  }
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    throw createError('Provide a scheduled time with a timezone.');
  }
  const date = new Date(value);
  if (!value || !Number.isFinite(date.getTime()) || date.getTime() <= Date.now()) {
    throw createError('Choose a future date and time for the announcement.');
  }
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

function imageUrl(row) {
  return /^[a-f0-9-]{36}\.(png|jpg|webp)$/.test(row.imagePath || '') ? `/api/announcements/${row.id}/image` : null;
}

function formatAnnouncement(row, audiences = []) {
  return {
    id: row.id,
    schoolId: row.schoolId,
    title: row.title,
    body: row.body,
    priority: row.priority,
    status: row.status,
    authorUserId: row.authorUserId,
    authorName: row.authorName,
    imageUrl: imageUrl(row),
    scheduledAt: row.scheduledAt,
    pinned: Boolean(row.isPinned),
    publishedAt: row.publishedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    audiences,
    isRead: Boolean(row.isRead)
  };
}

async function teacherCanAccessSection(connection, schoolId, teacherId, sectionId) {
  const [sections] = await connection.execute(
    `SELECT sections.id FROM sections
    LEFT JOIN section_teachers ON section_teachers.school_id = sections.school_id
      AND section_teachers.section_id = sections.id AND section_teachers.teacher_user_id = ?
    WHERE sections.id = ? AND sections.school_id = ? AND sections.status = 'active'
      AND (sections.adviser_user_id = ? OR section_teachers.id IS NOT NULL)
    LIMIT 1`,
    [teacherId, sectionId, schoolId, teacherId]
  );
  return Boolean(sections[0]);
}

async function validateAudiences(connection, user, audiences) {
  for (const audience of audiences) {
    if (audience.type !== 'section') continue;
    const [sections] = await connection.execute('SELECT id FROM sections WHERE id = ? AND school_id = ? AND status = \'active\' LIMIT 1', [audience.sectionId, user.schoolId]);
    if (!sections.length) throw createError('Announcement section was not found.', 404);
    if (user.role === 'teacher' && !(await teacherCanAccessSection(connection, user.schoolId, user.id, audience.sectionId))) {
      throw createError('You can only announce to your assigned sections.', 403);
    }
  }
  if (user.role === 'teacher' && audiences.some(audience => audience.type !== 'section')) {
    throw createError('Teachers can only announce to their assigned sections.', 403);
  }
}

async function getAnnouncement(connection, announcementId, user, lock = false) {
  const [rows] = await connection.execute(
    `SELECT announcements.id, announcements.school_id AS schoolId, announcements.title, announcements.body,
      announcements.priority, announcements.status, announcements.author_user_id AS authorUserId,
      authors.display_name AS authorName, announcements.image_path AS imagePath,
      DATE_FORMAT(announcements.scheduled_at, '%Y-%m-%dT%H:%i:%sZ') AS scheduledAt,
      announcements.is_pinned AS isPinned,
      announcements.published_at AS publishedAt, announcements.created_at AS createdAt, announcements.updated_at AS updatedAt
    FROM announcements INNER JOIN users AS authors ON authors.id = announcements.author_user_id
    WHERE announcements.id = ? AND announcements.school_id = ? LIMIT 1${lock ? ' FOR UPDATE' : ''}`,
    [announcementId, user.schoolId]
  );
  return rows[0] || null;
}

async function getAnnouncementAudiences(connection, announcementIds) {
  if (!announcementIds.length) return new Map();
  const placeholders = announcementIds.map(() => '?').join(', ');
  const [rows] = await connection.execute(
    `SELECT announcement_id AS announcementId, audience_type AS type, section_id AS sectionId
    FROM announcement_audiences WHERE announcement_id IN (${placeholders})`,
    announcementIds
  );
  return rows.reduce((result, row) => {
    const audiences = result.get(row.announcementId) || [];
    audiences.push({ type: row.type, sectionId: row.sectionId });
    result.set(row.announcementId, audiences);
    return result;
  }, new Map());
}

async function getAudienceRecipientIds(connection, schoolId, audiences) {
  const recipientIds = new Set();
  for (const audience of audiences) {
    if (audience.type === 'section') {
      const [recipients] = await connection.execute(
        `SELECT student_user_id AS userId FROM section_students
          WHERE school_id = ? AND section_id = ? AND withdrawn_at IS NULL
        UNION
        SELECT student_parent_links.parent_user_id AS userId FROM section_students
          INNER JOIN student_parent_links ON student_parent_links.student_user_id = section_students.student_user_id
            AND student_parent_links.school_id = section_students.school_id
          WHERE section_students.school_id = ? AND section_students.section_id = ? AND section_students.withdrawn_at IS NULL
        UNION
        SELECT adviser_user_id AS userId FROM sections
          WHERE school_id = ? AND id = ? AND adviser_user_id IS NOT NULL
        UNION
        SELECT teacher_user_id AS userId FROM section_teachers WHERE school_id = ? AND section_id = ?`,
        [schoolId, audience.sectionId, schoolId, audience.sectionId,
          schoolId, audience.sectionId, schoolId, audience.sectionId]
      );
      recipients.forEach(recipient => recipientIds.add(recipient.userId));
      continue;
    }
    const [recipients] = await connection.execute(
      `SELECT id AS userId FROM users WHERE school_id = ? AND account_status = 'active'${audience.type === 'all' ? '' : ' AND role = ?'}`,
      audience.type === 'all' ? [schoolId] : [schoolId, audience.type]
    );
    recipients.forEach(recipient => recipientIds.add(recipient.userId));
  }
  return [...recipientIds];
}

async function createNotifications(connection, announcement, audiences) {
  const recipientIds = (await getAudienceRecipientIds(connection, announcement.schoolId, audiences))
    .filter(userId => String(userId) !== String(announcement.authorUserId));
  if (!recipientIds.length) return [];

  const placeholders = recipientIds.map(() => '?').join(', ');
  await connection.execute(
    `INSERT INTO notifications (announcement_id, user_id, type, title, message, target_path)
    SELECT ?, users.id, 'announcement', 'New announcement', ?, NULL FROM users
    WHERE users.school_id = ? AND users.account_status = 'active' AND users.id IN (${placeholders})`,
    [announcement.id, announcement.title, announcement.schoolId, ...recipientIds]
  );
  return recipientIds;
}

async function queueAnnouncementEmails(connection, announcement, recipientIds) {
  if (!recipientIds.length) return;
  const placeholders = recipientIds.map(() => '?').join(', ');
  const [result] = await connection.execute(
    `INSERT IGNORE INTO announcement_email_outbox (school_id, announcement_id, user_id)
    SELECT ?, ?, users.id FROM users
    WHERE users.school_id = ? AND users.account_status = 'active' AND users.id IN (${placeholders})`,
    [announcement.schoolId, announcement.id, announcement.schoolId, ...recipientIds]
  );
  return result.affectedRows > 0;
}

function announcementVisibilitySql(user) {
  if (user.role === 'school_admin') return { where: 'announcements.school_id = ?', values: [user.schoolId] };
  const shared = [
    "EXISTS (SELECT 1 FROM announcement_audiences WHERE announcement_audiences.school_id = announcements.school_id AND announcement_audiences.announcement_id = announcements.id AND announcement_audiences.audience_type = 'all')",
    "EXISTS (SELECT 1 FROM announcement_audiences WHERE announcement_audiences.school_id = announcements.school_id AND announcement_audiences.announcement_id = announcements.id AND announcement_audiences.audience_type = ?)"
  ];
  const values = [user.schoolId, user.role];
  if (user.role === 'teacher') {
    shared.push(`EXISTS (SELECT 1 FROM announcement_audiences
      INNER JOIN sections ON sections.id = announcement_audiences.section_id
        AND sections.school_id = announcement_audiences.school_id
      LEFT JOIN section_teachers ON section_teachers.school_id = announcement_audiences.school_id
        AND section_teachers.section_id = sections.id AND section_teachers.teacher_user_id = ?
      WHERE announcement_audiences.school_id = announcements.school_id
      AND announcement_audiences.announcement_id = announcements.id AND announcement_audiences.audience_type = 'section'
      AND (sections.adviser_user_id = ? OR section_teachers.id IS NOT NULL))`);
    values.push(user.id, user.id);
  }
  if (user.role === 'student') {
    shared.push("EXISTS (SELECT 1 FROM announcement_audiences INNER JOIN section_students ON section_students.school_id = announcement_audiences.school_id AND section_students.section_id = announcement_audiences.section_id WHERE announcement_audiences.school_id = announcements.school_id AND announcement_audiences.announcement_id = announcements.id AND announcement_audiences.audience_type = 'section' AND section_students.student_user_id = ? AND section_students.withdrawn_at IS NULL)");
    values.push(user.id);
  }
  if (user.role === 'parent') {
    shared.push("EXISTS (SELECT 1 FROM announcement_audiences INNER JOIN section_students ON section_students.school_id = announcement_audiences.school_id AND section_students.section_id = announcement_audiences.section_id INNER JOIN student_parent_links ON student_parent_links.school_id = announcement_audiences.school_id AND student_parent_links.student_user_id = section_students.student_user_id WHERE announcement_audiences.school_id = announcements.school_id AND announcement_audiences.announcement_id = announcements.id AND announcement_audiences.audience_type = 'section' AND section_students.withdrawn_at IS NULL AND student_parent_links.parent_user_id = ?)");
    values.push(user.id);
  }
  return {
    where: `announcements.school_id = ? AND ((announcements.status = 'published' AND (${shared.join(' OR ')})) OR announcements.author_user_id = ?)`,
    values: [...values, user.id]
  };
}

async function listAnnouncements(req, res, next) {
  try {
    if (!req.user.schoolId || !['school_admin', 'teacher', 'student', 'parent'].includes(req.user.role)) throw createError('You do not have access to announcements.', 403);
    const database = getDatabase();
    const visibility = announcementVisibilitySql(req.user);
    const [rows] = await database.execute(
      `SELECT announcements.id, announcements.school_id AS schoolId, announcements.title, announcements.body,
        announcements.priority, announcements.status, announcements.author_user_id AS authorUserId,
        authors.display_name AS authorName, announcements.image_path AS imagePath,
        DATE_FORMAT(announcements.scheduled_at, '%Y-%m-%dT%H:%i:%sZ') AS scheduledAt,
        announcements.is_pinned AS isPinned,
        announcements.published_at AS publishedAt, announcements.created_at AS createdAt, announcements.updated_at AS updatedAt,
        announcement_reads.read_at AS readAt
      FROM announcements INNER JOIN users AS authors ON authors.id = announcements.author_user_id
      LEFT JOIN announcement_reads ON announcement_reads.school_id = announcements.school_id
        AND announcement_reads.announcement_id = announcements.id AND announcement_reads.user_id = ?
      WHERE ${visibility.where} ORDER BY announcements.is_pinned DESC, announcements.published_at DESC, announcements.created_at DESC`,
      [req.user.id, ...visibility.values]
    );
    const audienceMap = await getAnnouncementAudiences(database, rows.map(row => row.id));
    res.json({ announcements: rows.map(row => formatAnnouncement({ ...row, isRead: row.readAt }, audienceMap.get(row.id) || [])) });
  } catch (error) { next(error); }
}

async function createAnnouncement(req, res, next) {
  const connection = await getDatabase().getConnection();
  let newImage;
  let committed = false;
  try {
    if (!['school_admin', 'teacher'].includes(req.user.role)) throw createError('You do not have access to create announcements.', 403);
    const title = text(req.body.title, 255, 'Announcement title', true);
    const body = text(req.body.body, 20000, 'Announcement body', true);
    const priority = String(req.body.priority || 'normal').trim().toLowerCase();
    const status = String(req.body.status || 'published').trim().toLowerCase();
    if (!ANNOUNCEMENT_PRIORITIES.has(priority)) throw createError('Announcement priority is invalid.');
    if (!ANNOUNCEMENT_STATUSES.has(status)) throw createError('Announcement status is invalid.');
    if (req.body.imagePath !== undefined || req.body.pinned !== undefined) throw createError('Use the image upload and pin controls.');
    const schedule = scheduledTime(req.body.scheduledAt, status);
    const audiences = normalizeAudiences(req.body.audiences === undefined ? req.body.audience : req.body.audiences);
    if (req.file) newImage = await saveAnnouncementImage(req.file);
    await connection.beginTransaction();
    await validateAudiences(connection, req.user, audiences);
    const [result] = await connection.execute(
      `INSERT INTO announcements (school_id, title, body, priority, status, author_user_id, image_path, scheduled_at, published_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ${status === 'published' ? 'NOW()' : 'NULL'})`,
      [req.user.schoolId, title, body, priority, status, req.user.id, newImage || null, schedule]
    );
    for (const audience of audiences) await connection.execute('INSERT INTO announcement_audiences (school_id, announcement_id, audience_type, section_id) VALUES (?, ?, ?, ?)', [req.user.schoolId, result.insertId, audience.type, audience.sectionId]);
    const announcement = await getAnnouncement(connection, result.insertId, req.user);
    const recipientIds = status === 'published'
      ? await createNotifications(connection, announcement, audiences)
      : [];
    const emailQueued = recipientIds.length
      ? await queueAnnouncementEmails(connection, announcement, recipientIds)
      : false;
    await writeAuditLog(connection, req, status === 'published' ? 'announcement_published' : status === 'scheduled' ? 'announcement_scheduled' : 'announcement_draft_created', 'announcement', result.insertId, { summary: title });
    const savedAnnouncement = formatAnnouncement(announcement, audiences);
    await connection.commit();
    committed = true;
    res.status(201).json({ announcement: savedAnnouncement });
    if (emailQueued) wakeAnnouncementEmailWorker();
  } catch (error) {
    if (!committed) await connection.rollback();
    if (newImage && !committed) await deleteAnnouncementImage(newImage).catch(() => {});
    next(error);
  } finally { connection.release(); }
}

async function updateAnnouncement(req, res, next) {
  const connection = await getDatabase().getConnection();
  let newImage;
  let oldImage;
  let committed = false;
  try {
    if (!['school_admin', 'teacher'].includes(req.user.role)) throw createError('You do not have access to update announcements.', 403);
    const announcementId = parseId(req.params.announcementId, 'announcement ID');
    await connection.beginTransaction();
    const current = await getAnnouncement(connection, announcementId, req.user, true);
    if (!current || (req.user.role === 'teacher' && current.authorUserId !== req.user.id)) throw createError('Announcement was not found.', 404);
    const title = req.body.title === undefined ? current.title : text(req.body.title, 255, 'Announcement title', true);
    const body = req.body.body === undefined ? current.body : text(req.body.body, 20000, 'Announcement body', true);
    const priority = req.body.priority === undefined ? current.priority : String(req.body.priority).trim().toLowerCase();
    const status = req.body.status === undefined ? current.status : String(req.body.status).trim().toLowerCase();
    if (!ANNOUNCEMENT_PRIORITIES.has(priority)) throw createError('Announcement priority is invalid.');
    if (!ANNOUNCEMENT_STATUSES.has(status)) throw createError('Announcement status is invalid.');
    if (current.status === 'published' && status !== 'published') throw createError('Published announcements cannot be unpublished.');
    if (req.body.imagePath !== undefined || req.body.pinned !== undefined) throw createError('Use the image upload and pin controls.');
    const schedule = scheduledTime(status === 'scheduled' && req.body.scheduledAt === undefined ? current.scheduledAt : req.body.scheduledAt, status);
    const removeImage = req.body.removeImage === true || req.body.removeImage === 'true';
    if (req.file && removeImage) throw createError('Choose either a replacement image or remove the current image.');
    const replaceAudiences = req.body.audiences !== undefined || req.body.audience !== undefined;
    const audiences = replaceAudiences
      ? normalizeAudiences(req.body.audiences === undefined ? req.body.audience : req.body.audiences)
      : (await getAnnouncementAudiences(connection, [announcementId])).get(announcementId) || [];
    await validateAudiences(connection, req.user, audiences);
    if (req.file) newImage = await saveAnnouncementImage(req.file);
    if (req.file || removeImage) oldImage = current.imagePath;
    await connection.execute(
      `UPDATE announcements SET title = ?, body = ?, priority = ?, status = ?, image_path = ?, scheduled_at = ?,
        published_at = CASE WHEN ? = 'published' AND ? <> 'published' THEN NOW() ELSE published_at END
      WHERE id = ?`,
      [title, body, priority, status, newImage || (removeImage ? null : current.imagePath), schedule, status, current.status, announcementId]
    );
    if (replaceAudiences) {
      await connection.execute('DELETE FROM announcement_audiences WHERE announcement_id = ?', [announcementId]);
      for (const audience of audiences) await connection.execute('INSERT INTO announcement_audiences (school_id, announcement_id, audience_type, section_id) VALUES (?, ?, ?, ?)', [req.user.schoolId, announcementId, audience.type, audience.sectionId]);
    }
    const updated = await getAnnouncement(connection, announcementId, req.user);
    const recipientIds = current.status !== 'published' && status === 'published'
      ? await createNotifications(connection, updated, audiences)
      : [];
    const emailQueued = recipientIds.length
      ? await queueAnnouncementEmails(connection, updated, recipientIds)
      : false;
    const actionType = current.status !== 'published' && status === 'published'
      ? 'announcement_published'
      : 'announcement_updated';
    await writeAuditLog(connection, req, actionType, 'announcement', announcementId, { summary: title });
    const savedAnnouncement = formatAnnouncement(updated, audiences);
    await connection.commit();
    committed = true;
    if (oldImage) await deleteAnnouncementImage(oldImage).catch(error => console.error('Announcement image cleanup failed.', error));
    res.json({ announcement: savedAnnouncement });
    if (emailQueued) wakeAnnouncementEmailWorker();
  } catch (error) {
    if (!committed) await connection.rollback();
    if (newImage && !committed) await deleteAnnouncementImage(newImage).catch(() => {});
    next(error);
  } finally { connection.release(); }
}

async function deleteAnnouncement(req, res, next) {
  const connection = await getDatabase().getConnection();
  let transactionStarted = false;
  try {
    if (!['school_admin', 'teacher'].includes(req.user.role) || !req.user.schoolId) {
      throw createError('You do not have access to delete announcements.', 403);
    }

    const announcementId = parseId(req.params.announcementId, 'announcement ID');
    await connection.beginTransaction();
    transactionStarted = true;

    const [rows] = await connection.execute(
      `SELECT id, title, image_path AS imagePath, author_user_id AS authorUserId
      FROM announcements WHERE id = ? AND school_id = ? FOR UPDATE`,
      [announcementId, req.user.schoolId]
    );
    const announcement = rows[0];
    if (!announcement || (req.user.role === 'teacher' && Number(announcement.authorUserId) !== Number(req.user.id))) {
      throw createError('Announcement was not found.', 404);
    }

    await connection.execute(
      'DELETE FROM announcements WHERE id = ? AND school_id = ?',
      [announcementId, req.user.schoolId]
    );
    await writeAuditLog(connection, req, 'announcement_deleted', 'announcement', announcementId, { summary: announcement.title });
    await connection.commit();
    transactionStarted = false;
    if (announcement.imagePath) await deleteAnnouncementImage(announcement.imagePath).catch(error => console.error('Announcement image cleanup failed.', error));
    res.status(204).send();
  } catch (error) {
    if (transactionStarted) {
      try { await connection.rollback(); } catch { /* Preserve the original error. */ }
    }
    next(error);
  } finally { connection.release(); }
}

async function markAnnouncementRead(req, res, next) {
  const connection = await getDatabase().getConnection();
  try {
    const announcementId = parseId(req.params.announcementId, 'announcement ID');
    const visibility = announcementVisibilitySql(req.user);
    const [announcements] = await connection.execute(`SELECT announcements.id FROM announcements WHERE announcements.id = ? AND ${visibility.where} LIMIT 1`, [announcementId, ...visibility.values]);
    if (!announcements.length) throw createError('Announcement was not found.', 404);
    await connection.execute('INSERT INTO announcement_reads (school_id, announcement_id, user_id, read_at) VALUES (?, ?, ?, NOW()) ON DUPLICATE KEY UPDATE read_at = read_at', [req.user.schoolId, announcementId, req.user.id]);
    res.status(204).send();
  } catch (error) { next(error); } finally { connection.release(); }
}

async function getAnnouncementImage(req, res, next) {
  try {
    const announcementId = parseId(req.params.announcementId, 'announcement ID');
    const visibility = announcementVisibilitySql(req.user);
    const [rows] = await getDatabase().execute(
      `SELECT announcements.image_path AS imagePath FROM announcements
      WHERE announcements.id = ? AND ${visibility.where} LIMIT 1`,
      [announcementId, ...visibility.values]
    );
    const name = rows[0]?.imagePath;
    if (!name || !/^[a-f0-9-]{36}\.(png|jpg|webp)$/.test(name)) throw createError('Announcement image was not found.', 404);
    const mime = name.endsWith('.png') ? 'image/png' : name.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
    let selected;
    try { selected = await selectDisplayImage(imageDirectory, name, 'announcement', mime); }
    catch (error) { if (error.code === 'ENOENT') throw createError('Announcement image was not found.', 404); throw error; }
    let handle;
    try { handle = await fs.promises.open(selected.filePath, 'r'); }
    catch (error) {
      if (selected.mimeType !== 'image/webp' || selected.filePath === path.join(imageDirectory, name)) {
        if (error.code === 'ENOENT') throw createError('Announcement image was not found.', 404);
        throw error;
      }
      selected = { filePath: path.join(imageDirectory, name), mimeType: mime, version: `${name}:original` };
      try { handle = await fs.promises.open(selected.filePath, 'r'); }
      catch (sourceError) {
        if (sourceError.code === 'ENOENT') throw createError('Announcement image was not found.', 404);
        throw sourceError;
      }
    }
    res.set({ 'Content-Type': selected.mimeType, 'Content-Disposition': 'inline', 'X-Content-Type-Options': 'nosniff' });
    if (setPrivateImageCache(req, res, selected.version)) {
      await handle.close();
      return res.status(304).end();
    }
    handle.createReadStream()
      .on('error', error => next(error.code === 'ENOENT' ? createError('Announcement image was not found.', 404) : error))
      .pipe(res);
  } catch (error) { next(error); }
}

async function setAnnouncementPinned(req, res, next) {
  const connection = await getDatabase().getConnection();
  try {
    const announcementId = parseId(req.params.announcementId, 'announcement ID');
    if (req.user.role !== 'school_admin') throw createError('Only a school administrator can pin announcements.', 403);
    if (typeof req.body.pinned !== 'boolean') throw createError('Pinned must be true or false.');
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      `SELECT id, title, status FROM announcements WHERE id = ? AND school_id = ? FOR UPDATE`,
      [announcementId, req.user.schoolId]
    );
    if (!rows.length) throw createError('Announcement was not found.', 404);
    if (rows[0].status !== 'published') throw createError('Only published announcements can be pinned.');
    await connection.execute('UPDATE announcements SET is_pinned = ? WHERE id = ? AND school_id = ?', [req.body.pinned ? 1 : 0, announcementId, req.user.schoolId]);
    await writeAuditLog(connection, req, req.body.pinned ? 'announcement_pinned' : 'announcement_unpinned', 'announcement', announcementId, { summary: rows[0].title });
    const updated = formatAnnouncement(await getAnnouncement(connection, announcementId, req.user));
    await connection.commit();
    res.json({ announcement: updated });
  } catch (error) {
    await connection.rollback();
    next(error);
  } finally { connection.release(); }
}

async function publishDueAnnouncements() {
  const database = getDatabase();
  const [due] = await database.execute(
    `SELECT announcements.id FROM announcements
    INNER JOIN schools ON schools.id = announcements.school_id
    WHERE announcements.status = 'scheduled' AND announcements.scheduled_at <= UTC_TIMESTAMP()
      AND schools.registration_status = 'active'
    ORDER BY announcements.scheduled_at, announcements.id LIMIT 20`
  );
  let emailQueued = false;
  for (const item of due) {
    const connection = await database.getConnection();
    try {
      await connection.beginTransaction();
      const [[row]] = await connection.execute(
        `SELECT id, school_id AS schoolId, author_user_id AS authorUserId, title
        FROM announcements WHERE id = ? AND status = 'scheduled' AND scheduled_at <= UTC_TIMESTAMP() FOR UPDATE`, [item.id]
      );
      if (!row) { await connection.rollback(); continue; }
      const [[school]] = await connection.execute('SELECT registration_status AS status FROM schools WHERE id = ?', [row.schoolId]);
      if (school?.status !== 'active') { await connection.rollback(); continue; }
      await connection.execute("UPDATE announcements SET status = 'published', scheduled_at = NULL, published_at = NOW() WHERE id = ? AND school_id = ?", [row.id, row.schoolId]);
      const announcement = await getAnnouncement(connection, row.id, { schoolId: row.schoolId });
      const audiences = (await getAnnouncementAudiences(connection, [row.id])).get(row.id) || [];
      const recipients = await createNotifications(connection, announcement, audiences);
      if (recipients.length) emailQueued = Boolean(await queueAnnouncementEmails(connection, announcement, recipients)) || emailQueued;
      await writeAuditLog(connection, { user: { id: null, schoolId: row.schoolId } }, 'announcement_published', 'announcement', row.id, { summary: row.title, scheduled: true });
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      console.error('Scheduled announcement could not be published.', item.id, error);
    } finally { connection.release(); }
  }
  if (emailQueued) wakeAnnouncementEmailWorker();
}

module.exports = { createAnnouncement, deleteAnnouncement, getAnnouncementImage, listAnnouncements, markAnnouncementRead, publishDueAnnouncements, setAnnouncementPinned, updateAnnouncement };
