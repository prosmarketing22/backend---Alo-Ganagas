-- ============================================
-- ÍNDICES PARCIALES - db_alo_ganagas
-- Índices con condiciones WHERE que Prisma no soporta
-- ============================================

-- 1. Índice para notificaciones no leídas activas por usuario
DROP INDEX IF EXISTS idx_notifications_user_unread;
CREATE INDEX idx_notifications_user_unread
ON notifications (user_id, is_read)
WHERE is_read = false AND status = 'active';

-- 2. Índice para pedidos con pago pre-registrado pendientes
DROP INDEX IF EXISTS idx_orders_preregistered_pending;
CREATE INDEX idx_orders_preregistered_pending
ON orders (deliverer_id, order_status, payment_preregistered_by)
WHERE payment_preregistered_by IS NOT NULL
  AND order_status IN ('ASIGNADO', 'EN_CAMINO');

-- 3. Índice para documentos OSINERGMIN con fecha de expiración
DROP INDEX IF EXISTS idx_osinergmin_expiration;
CREATE INDEX idx_osinergmin_expiration
ON osinergmin_documents (expiration_date)
WHERE expiration_date IS NOT NULL AND status = 'active';

-- 4. Índice para documentos OSINERGMIN publicados y activos
DROP INDEX IF EXISTS idx_osinergmin_published_active;
CREATE INDEX idx_osinergmin_published_active
ON osinergmin_documents (status, is_published, display_order, publication_date DESC)
WHERE status = 'active' AND is_published = true;

-- ============================================
-- FIN DE ÍNDICES PARCIALES
-- ============================================
