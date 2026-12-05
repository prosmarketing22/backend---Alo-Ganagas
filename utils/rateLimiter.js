// ============================================================
// RATE LIMITER - Límite simple en memoria por clave (p. ej. IP) y ventana de tiempo.
// Pensado para endpoints públicos sensibles (recuperación de contraseña).
// Se reinicia con el servidor; los límites por usuario viven en la BD.
// ============================================================

/** IP real del cliente: nginx la envía en X-Real-IP (la pone él, no el cliente). */
const getClientIp = (req) => {
  const realIp = req.headers['x-real-ip'];
  if (realIp) return String(realIp).trim();
  const forwarded = req.headers['x-forwarded-for'];
  if (forwarded) return String(forwarded).split(',')[0].trim();
  return req.ip || req.socket?.remoteAddress || 'unknown';
};

/**
 * @param {{ windowMs: number, max: number }} options
 * @returns {(key: string) => { allowed: boolean, retryAfterSeconds: number }}
 */
const createRateLimiter = ({ windowMs, max }) => {
  const hits = new Map();

  // Limpieza periódica para que el mapa no crezca sin límite
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, times] of hits) {
      const recent = times.filter((t) => now - t < windowMs);
      if (recent.length) hits.set(key, recent);
      else hits.delete(key);
    }
  }, windowMs);
  timer.unref?.();

  return (key) => {
    const now = Date.now();
    const recent = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (recent.length >= max) {
      hits.set(key, recent);
      return { allowed: false, retryAfterSeconds: Math.ceil((windowMs - (now - recent[0])) / 1000) };
    }
    recent.push(now);
    hits.set(key, recent);
    return { allowed: true, retryAfterSeconds: 0 };
  };
};

module.exports = { getClientIp, createRateLimiter };
