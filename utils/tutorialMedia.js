// ============================================================
// VIDEOTUTORIALES Y BENEFICIOS - reglas de archivos y enlaces
// Única fuente de los tipos de contenido, formatos aceptados, límites
// de tamaño y de cómo se reconoce un enlace de video que se puede
// reproducir dentro de la App (reproductor integrado).
// La copia del frontend está en src/utils/tutorialMedia.js.
// ============================================================

const CONTENT_TYPES = ['VIDEO', 'PDF', 'LINK'];

// Origen del video: archivo subido a nuestro almacenamiento o enlace externo
const VIDEO_SOURCES = ['FILE', 'URL'];

const MB = 1024 * 1024;
const LIMITS = {
  video: 300 * MB,
  pdf: 30 * MB,
  cover: 8 * MB
};

const TEXT_LIMITS = {
  sectionName: 80,
  sectionDescription: 300,
  title: 120,
  description: 1000,
  url: 1000
};

// MIME aceptados por campo del formulario
const VIDEO_MIMES = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'video/x-m4v': 'm4v',
  'video/3gpp': '3gp'
};
const PDF_MIMES = { 'application/pdf': 'pdf' };
const IMAGE_MIMES = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif'
};

// Algunos navegadores mandan "application/octet-stream": se deduce por la extensión
const EXTENSION_MIMES = {
  mp4: 'video/mp4',
  m4v: 'video/x-m4v',
  webm: 'video/webm',
  mov: 'video/quicktime',
  '3gp': 'video/3gpp',
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif'
};

const resolveMime = (file) => {
  const declared = String(file?.mimetype || '').toLowerCase();
  if (declared && declared !== 'application/octet-stream') return declared;
  const ext = String(file?.originalname || '').split('.').pop()?.toLowerCase() || '';
  return EXTENSION_MIMES[ext] || declared;
};

const isVideoMime = (mime) => Boolean(VIDEO_MIMES[mime]);
const isPdfMime = (mime) => Boolean(PDF_MIMES[mime]);
const isImageMime = (mime) => Boolean(IMAGE_MIMES[mime]);

const extensionFor = (mime) => VIDEO_MIMES[mime] || PDF_MIMES[mime] || IMAGE_MIMES[mime] || 'bin';

const parseHttpUrl = (value) => {
  const text = String(value || '').trim();
  if (!text) return null;
  try {
    const url = new URL(text);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    return url;
  } catch {
    return null;
  }
};

const YOUTUBE_ID = /^[A-Za-z0-9_-]{6,20}$/;

/**
 * Reconoce un enlace de video que se puede ver con un reproductor integrado.
 * @returns {{ provider: 'YOUTUBE'|'VIMEO'|'DRIVE'|'DIRECT', id?: string } | null}
 */
const parseVideoUrl = (value) => {
  const url = parseHttpUrl(value);
  if (!url) return null;
  const host = url.hostname.replace(/^www\./, '').replace(/^m\./, '').toLowerCase();
  const parts = url.pathname.split('/').filter(Boolean);

  if (host === 'youtu.be' && YOUTUBE_ID.test(parts[0] || '')) {
    return { provider: 'YOUTUBE', id: parts[0] };
  }
  if (host === 'youtube.com' || host === 'youtube-nocookie.com' || host === 'music.youtube.com') {
    const v = url.searchParams.get('v');
    if (v && YOUTUBE_ID.test(v)) return { provider: 'YOUTUBE', id: v };
    if (['shorts', 'embed', 'live', 'v'].includes(parts[0]) && YOUTUBE_ID.test(parts[1] || '')) {
      return { provider: 'YOUTUBE', id: parts[1] };
    }
    return null;
  }
  if (host === 'vimeo.com' || host === 'player.vimeo.com') {
    const id = parts.find((p) => /^\d{5,}$/.test(p));
    return id ? { provider: 'VIMEO', id } : null;
  }
  if (host === 'drive.google.com') {
    const index = parts.indexOf('d');
    const id = index >= 0 ? parts[index + 1] : url.searchParams.get('id');
    return id && /^[A-Za-z0-9_-]{10,}$/.test(id) ? { provider: 'DRIVE', id } : null;
  }
  if (/\.(mp4|m4v|webm)$/i.test(url.pathname)) {
    return { provider: 'DIRECT' };
  }
  return null;
};

module.exports = {
  CONTENT_TYPES,
  VIDEO_SOURCES,
  LIMITS,
  TEXT_LIMITS,
  resolveMime,
  isVideoMime,
  isPdfMime,
  isImageMime,
  extensionFor,
  parseHttpUrl,
  parseVideoUrl
};
