const crypto = require('crypto');
const tutorialModel = require('../models/tutorialModel');
const s3Service = require('../services/s3Service');
const { cleanupTutorialFiles } = require('../config/multerTutorials');
const {
  CONTENT_TYPES, VIDEO_SOURCES, LIMITS, TEXT_LIMITS,
  resolveMime, isVideoMime, isPdfMime, isImageMime, extensionFor,
  parseHttpUrl, parseVideoUrl
} = require('../utils/tutorialMedia');

const { TutorialError } = tutorialModel;

// ============================================================
// VIDEOTUTORIALES Y BENEFICIOS
// Cliente: lee el catálogo publicado y registra lo que abre.
// GERENTE: secciones y contenidos (videos, PDF, enlaces, portadas,
// orden y activar/desactivar) sin necesidad de actualizar el APK.
// ============================================================

const handle = (label, fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (error) {
    if (error instanceof TutorialError) {
      return res.status(error.status || 400).json({
        success: false,
        message: error.message,
        error: error.message,
        errors: error.errors
      });
    }
    console.error(`Error en tutoriales (${label}):`, error);
    res.status(500).json({ success: false, message: 'Error interno al procesar los tutoriales', error: error.message });
  } finally {
    await cleanupTutorialFiles(req);
  }
};

const toInt = (value) => {
  const n = Number(value);
  return Number.isInteger(n) ? n : null;
};

const clean = (value) => (value === undefined || value === null ? '' : String(value).trim());

// Los formularios multipart mandan los booleanos como texto
const parseBool = (value, fallback) => {
  if (value === undefined || value === null || value === '') return fallback;
  return value === true || value === 1 || ['true', '1', 'on', 'si', 'sí'].includes(String(value).toLowerCase());
};

const MB = 1024 * 1024;

// multer entrega el nombre original decodificado como latin1: se recuperan las tildes
const originalName = (file) => {
  const raw = file?.originalname || '';
  const fixed = Buffer.from(raw, 'latin1').toString('utf8');
  return (fixed.includes('�') ? raw : fixed).slice(0, 255);
};

const validationError = (errors) => {
  const error = new TutorialError(errors[0], 400);
  error.errors = errors;
  return error;
};

const parseId = (value, label = 'Identificador') => {
  const id = toInt(value);
  if (!id || id < 1) throw new TutorialError(`${label} no válido`, 400);
  return id;
};

// ============================================================
// Cliente
// ============================================================

const getCatalog = handle('getCatalog', async (req, res) => {
  const sections = await tutorialModel.getPublicCatalog();
  res.json({ success: true, data: { sections } });
});

const registerView = handle('registerView', async (req, res) => {
  const id = parseId(req.params.id);
  // Solo cuentan las aperturas de clientes (no las vistas previas de Gerencia)
  if (req.user?.role_code === 'CLIENTE') await tutorialModel.registerView(id);
  res.json({ success: true });
});

// ============================================================
// Gerencia: secciones
// ============================================================

const getAdminCatalog = handle('getAdminCatalog', async (req, res) => {
  const sections = await tutorialModel.getAdminCatalog();
  res.json({ success: true, data: { sections, limits: LIMITS } });
});

const readSectionPayload = (body = {}, existing = null) => {
  const name = clean(body.name);
  const description = clean(body.description);
  const errors = [];
  if (!name) errors.push('Escribe el nombre de la sección.');
  if (name.length > TEXT_LIMITS.sectionName) errors.push(`El nombre admite hasta ${TEXT_LIMITS.sectionName} caracteres.`);
  if (description.length > TEXT_LIMITS.sectionDescription) {
    errors.push(`La descripción admite hasta ${TEXT_LIMITS.sectionDescription} caracteres.`);
  }
  if (errors.length) throw validationError(errors);
  return {
    name,
    description: description || null,
    is_active: parseBool(body.is_active, existing ? existing.is_active : true)
  };
};

const createSection = handle('createSection', async (req, res) => {
  const section = await tutorialModel.createSection(readSectionPayload(req.body), req.user.id);
  res.status(201).json({ success: true, data: section, message: 'Sección creada' });
});

const updateSection = handle('updateSection', async (req, res) => {
  const id = parseId(req.params.id, 'Sección');
  const existing = await tutorialModel.getSectionById(id);
  if (!existing) throw new TutorialError('Sección no encontrada', 404);
  const section = await tutorialModel.updateSection(id, readSectionPayload(req.body, existing), req.user.id);
  res.json({ success: true, data: section, message: 'Sección guardada' });
});

const setSectionActive = handle('setSectionActive', async (req, res) => {
  const id = parseId(req.params.id, 'Sección');
  const section = await tutorialModel.setSectionActive(id, parseBool(req.body?.is_active, true), req.user.id);
  res.json({ success: true, data: section, message: section.is_active ? 'Sección activada' : 'Sección desactivada' });
});

const reorderSections = handle('reorderSections', async (req, res) => {
  await tutorialModel.reorderSections(req.body?.ids, req.user.id);
  res.json({ success: true, message: 'Orden guardado' });
});

const deleteSection = handle('deleteSection', async (req, res) => {
  const id = parseId(req.params.id, 'Sección');
  const keys = await tutorialModel.deleteSection(id);
  await Promise.all(keys.map((key) => s3Service.deleteFile(key)));
  res.json({ success: true, message: 'Sección eliminada' });
});

// ============================================================
// Gerencia: contenidos
// ============================================================

/**
 * Valida el formulario de un contenido y decide qué archivos se suben,
 * se conservan o se descartan. No toca el almacenamiento ni la base.
 */
const readItemPayload = async (req, existing = null) => {
  const body = req.body || {};
  const media = req.files?.media?.[0] || null;
  const cover = req.files?.cover?.[0] || null;
  const mediaMime = media ? resolveMime(media) : null;
  const coverMime = cover ? resolveMime(cover) : null;
  const errors = [];

  const title = clean(body.title);
  const description = clean(body.description);
  if (!title) errors.push('Escribe el título del tutorial.');
  if (title.length > TEXT_LIMITS.title) errors.push(`El título admite hasta ${TEXT_LIMITS.title} caracteres.`);
  if (description.length > TEXT_LIMITS.description) {
    errors.push(`La descripción admite hasta ${TEXT_LIMITS.description} caracteres.`);
  }

  const sectionId = toInt(body.section_id ?? existing?.section_id);
  if (!sectionId || !(await tutorialModel.getSectionById(sectionId))) errors.push('Elige una sección válida.');

  const contentType = clean(body.content_type || existing?.content_type).toUpperCase();
  if (!CONTENT_TYPES.includes(contentType)) errors.push('Elige el tipo de contenido: Video, PDF o Enlace.');

  const payload = {
    section_id: sectionId,
    title,
    description: description || null,
    content_type: contentType,
    is_active: parseBool(body.is_active, existing ? existing.is_active : true),
    file_path: null,
    file_name: null,
    file_mime: null,
    file_size: null,
    external_url: null,
    duration_seconds: null,
    cover_path: existing?.cover_path || null
  };

  // Archivo actual que se puede conservar si no se sube otro del mismo tipo
  const keepFile = (accepts) => {
    if (!existing?.file_path || !accepts(existing.file_mime)) return false;
    Object.assign(payload, {
      file_path: existing.file_path,
      file_name: existing.file_name,
      file_mime: existing.file_mime,
      file_size: existing.file_size
    });
    return true;
  };
  let newMedia = null;

  if (contentType === 'VIDEO') {
    const fallbackSource = existing?.external_url && !existing?.file_path ? 'URL' : 'FILE';
    const source = clean(body.video_source || fallbackSource).toUpperCase();
    if (!VIDEO_SOURCES.includes(source)) errors.push('Elige si el video se sube o se enlaza.');

    if (source === 'URL') {
      const url = clean(body.external_url);
      if (!url) errors.push('Pega el enlace del video.');
      else if (url.length > TEXT_LIMITS.url) errors.push('El enlace es demasiado largo.');
      else if (!parseVideoUrl(url)) {
        errors.push('Ese enlace no se puede reproducir dentro de la App. Usa un enlace de YouTube, Vimeo o Google Drive, o sube el archivo de video.');
      }
      payload.external_url = url;
    } else if (source === 'FILE') {
      if (media) {
        if (!isVideoMime(mediaMime)) errors.push('El archivo debe ser un video MP4, WEBM o MOV.');
        else if (media.size > LIMITS.video) errors.push(`El video supera el máximo de ${LIMITS.video / MB} MB.`);
        else {
          newMedia = { file: media, mime: mediaMime, folder: 'videos' };
          const duration = toInt(Math.round(Number(body.duration_seconds)));
          payload.duration_seconds = duration !== null && duration >= 0 && duration <= 86400 ? duration : null;
        }
      } else if (keepFile(isVideoMime)) {
        payload.duration_seconds = existing.duration_seconds;
      } else {
        errors.push('Sube el archivo de video.');
      }
    }
  } else if (contentType === 'PDF') {
    if (media) {
      if (!isPdfMime(mediaMime)) errors.push('El archivo debe ser un documento PDF.');
      else if (media.size > LIMITS.pdf) errors.push(`El PDF supera el máximo de ${LIMITS.pdf / MB} MB.`);
      else newMedia = { file: media, mime: mediaMime, folder: 'docs' };
    } else if (!keepFile(isPdfMime)) {
      errors.push('Sube el documento PDF.');
    }
  } else if (contentType === 'LINK') {
    const url = clean(body.external_url);
    if (!url) errors.push('Escribe el enlace.');
    else if (url.length > TEXT_LIMITS.url) errors.push('El enlace es demasiado largo.');
    else if (!parseHttpUrl(url)) errors.push('Escribe un enlace válido que empiece con https://');
    payload.external_url = url;
  }

  let newCover = null;
  if (cover) {
    if (!isImageMime(coverMime)) errors.push('La portada debe ser una imagen JPG, PNG, WEBP o GIF.');
    else if (cover.size > LIMITS.cover) errors.push(`La portada supera el máximo de ${LIMITS.cover / MB} MB.`);
    else newCover = { file: cover, mime: coverMime, folder: 'covers' };
  } else if (parseBool(body.remove_cover, false)) {
    payload.cover_path = null;
  }

  if (errors.length) throw validationError(errors);
  return { payload, newMedia, newCover };
};

const uploadNewFile = async ({ file, mime, folder }) => {
  const key = `tutorials/${folder}/${crypto.randomUUID()}.${extensionFor(mime)}`;
  await s3Service.uploadFileFromPath(key, file.path, mime);
  return key;
};

/**
 * Sube los archivos nuevos, guarda en la base y recién entonces borra los archivos
 * reemplazados. Si la base falla, se borran los recién subidos (no quedan huérfanos).
 */
const persistItem = async ({ payload, newMedia, newCover }, save, existing = null) => {
  const uploaded = [];
  try {
    if (newMedia) {
      const key = await uploadNewFile(newMedia);
      uploaded.push(key);
      Object.assign(payload, {
        file_path: key,
        file_name: originalName(newMedia.file),
        file_mime: newMedia.mime,
        file_size: newMedia.file.size
      });
    }
    if (newCover) {
      const key = await uploadNewFile(newCover);
      uploaded.push(key);
      payload.cover_path = key;
    }
    const item = await save(payload);

    const stillUsed = new Set([item.file_path, item.cover_path].filter(Boolean));
    const replaced = [existing?.file_path, existing?.cover_path].filter((key) => key && !stillUsed.has(key));
    await Promise.all(replaced.map((key) => s3Service.deleteFile(key)));
    return item;
  } catch (error) {
    await Promise.all(uploaded.map((key) => s3Service.deleteFile(key)));
    throw error;
  }
};

const createItem = handle('createItem', async (req, res) => {
  const parsed = await readItemPayload(req);
  const item = await persistItem(parsed, (payload) => tutorialModel.createItem(payload, req.user.id));
  res.status(201).json({ success: true, data: item, message: 'Tutorial publicado' });
});

const updateItem = handle('updateItem', async (req, res) => {
  const id = parseId(req.params.id, 'Tutorial');
  const existing = await tutorialModel.getItemById(id);
  if (!existing) throw new TutorialError('Tutorial no encontrado', 404);
  const parsed = await readItemPayload(req, existing);
  const item = await persistItem(parsed, (payload) => tutorialModel.updateItem(id, payload, req.user.id), existing);
  res.json({ success: true, data: item, message: 'Tutorial guardado' });
});

const setItemActive = handle('setItemActive', async (req, res) => {
  const id = parseId(req.params.id, 'Tutorial');
  const item = await tutorialModel.setItemActive(id, parseBool(req.body?.is_active, true), req.user.id);
  res.json({ success: true, data: item, message: item.is_active ? 'Tutorial activado' : 'Tutorial desactivado' });
});

const reorderItems = handle('reorderItems', async (req, res) => {
  const sectionId = parseId(req.body?.section_id, 'Sección');
  await tutorialModel.reorderItems(sectionId, req.body?.ids, req.user.id);
  res.json({ success: true, message: 'Orden guardado' });
});

const deleteItem = handle('deleteItem', async (req, res) => {
  const id = parseId(req.params.id, 'Tutorial');
  const keys = await tutorialModel.deleteItem(id);
  await Promise.all(keys.map((key) => s3Service.deleteFile(key)));
  res.json({ success: true, message: 'Tutorial eliminado' });
});

module.exports = {
  getCatalog,
  registerView,
  getAdminCatalog,
  createSection,
  updateSection,
  setSectionActive,
  reorderSections,
  deleteSection,
  createItem,
  updateItem,
  setItemActive,
  reorderItems,
  deleteItem
};
