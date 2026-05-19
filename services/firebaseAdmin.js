// ============================================================
// Firebase Admin SDK - Singleton para envío de pushes FCM
// Lee credenciales desde:
//   FIREBASE_CREDENTIALS_JSON  -> ruta a un archivo JSON
//   FIREBASE_CREDENTIALS_BASE64 -> contenido base64 del JSON (alternativa)
//   FIREBASE_PROJECT_ID         -> requerido cuando se usa BASE64
// Si no hay credenciales, exporta null y los envíos quedan deshabilitados.
// ============================================================
const fs = require('fs');
const path = require('path');

let admin = null;
let initialized = false;
let messaging = null;

const tryRequireAdmin = () => {
  try {
    return require('firebase-admin');
  } catch (err) {
    console.warn('[firebase-admin] paquete no instalado todavía:', err.message);
    return null;
  }
};

const loadCredential = () => {
  const jsonPath = process.env.FIREBASE_CREDENTIALS_JSON;
  if (jsonPath) {
    const absolute = path.isAbsolute(jsonPath) ? jsonPath : path.resolve(process.cwd(), jsonPath);
    if (!fs.existsSync(absolute)) {
      console.warn(`[firebase-admin] FIREBASE_CREDENTIALS_JSON no encontrado en ${absolute}`);
      return null;
    }
    return JSON.parse(fs.readFileSync(absolute, 'utf8'));
  }

  const base64 = process.env.FIREBASE_CREDENTIALS_BASE64;
  if (base64) {
    try {
      return JSON.parse(Buffer.from(base64, 'base64').toString('utf8'));
    } catch (err) {
      console.error('[firebase-admin] No se pudo parsear FIREBASE_CREDENTIALS_BASE64:', err.message);
      return null;
    }
  }

  return null;
};

const initialize = () => {
  if (initialized) return messaging;
  initialized = true;

  admin = tryRequireAdmin();
  if (!admin) return null;

  const credential = loadCredential();
  if (!credential) {
    console.warn('[firebase-admin] Sin credenciales configuradas. Push notifications deshabilitadas.');
    return null;
  }

  try {
    admin.initializeApp({
      credential: admin.credential.cert(credential),
      projectId: credential.project_id || process.env.FIREBASE_PROJECT_ID
    });
    messaging = admin.messaging();
    console.log(`[firebase-admin] Inicializado para proyecto: ${credential.project_id || process.env.FIREBASE_PROJECT_ID}`);
    return messaging;
  } catch (err) {
    console.error('[firebase-admin] Error al inicializar:', err.message);
    return null;
  }
};

const getMessaging = () => {
  if (!initialized) initialize();
  return messaging;
};

const isInvalidTokenError = (err) => {
  const code = err?.errorInfo?.code || err?.code;
  return code === 'messaging/registration-token-not-registered'
    || code === 'messaging/invalid-registration-token'
    || code === 'messaging/invalid-argument';
};

module.exports = {
  initialize,
  getMessaging,
  isInvalidTokenError
};
