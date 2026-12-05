const crypto = require('crypto');

// ============================================================
// SECRET BOX - Cifrado simétrico (AES-256-GCM) para guardar secretos en la BD
// (p. ej. la contraseña SMTP del correo de envío). Nunca se devuelven al frontend.
//
// Clave: EMAIL_SECRET_KEY si existe; si no, JWT_SECRET. Si la clave cambia, los
// secretos guardados dejan de poder descifrarse y el GERENTE debe volver a
// ingresarlos (decrypt devuelve null en ese caso).
// ============================================================

const ALGORITHM = 'aes-256-gcm';
const VERSION = 'v1';

const getKey = () => {
  const base = process.env.EMAIL_SECRET_KEY || process.env.JWT_SECRET;
  if (!base) throw new Error('Falta EMAIL_SECRET_KEY o JWT_SECRET para cifrar secretos');
  return crypto.createHash('sha256').update(String(base)).digest();
};

/** Cifra un texto. Formato: v1:iv:tag:datos (base64). */
const encrypt = (plain) => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, getKey(), iv);
  const data = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString('base64'), tag.toString('base64'), data.toString('base64')].join(':');
};

/** Descifra lo producido por encrypt. Devuelve null si no se puede (clave distinta o dato dañado). */
const decrypt = (payload) => {
  if (!payload) return null;
  try {
    const [version, iv, tag, data] = String(payload).split(':');
    if (version !== VERSION || !iv || !tag || !data) return null;
    const decipher = crypto.createDecipheriv(ALGORITHM, getKey(), Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
};

module.exports = { encrypt, decrypt };
