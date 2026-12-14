// ============================================================
// ESTADO DE ACCESO A LA APP - fragmentos SQL compartidos
// (listado de clientes, envío de accesos e historial)
//
// Estado del cliente (columna "Estado de App"):
//   CUENTA_ACTIVADA  el cliente ya ingresó a la App (users.first_login_at)
//   ACCESO_ENVIADO   el último envío confirmado quedó ENVIADO (✓) o ENTREGADO (✓✓)
//   ERROR_ENVIO      el último envío confirmado no se pudo completar
//   SIN_ENVIAR       nunca se confirmó un envío. Un mensaje solo PREPARADO (se abrió
//                    WhatsApp pero nadie confirmó) NO cuenta como enviado.
//
// Requiere los alias c (customers) y u (users del cliente).
// ============================================================

const APP_STATUSES = ['SIN_ENVIAR', 'ACCESO_ENVIADO', 'CUENTA_ACTIVADA', 'ERROR_ENVIO'];

const APP_ACCESS_JOINS = `
  LEFT JOIN LATERAL (
    SELECT s.id, s.status, s.prepared_at, s.sent_at, s.delivered_at, s.failed_at, s.error_reason
    FROM customer_app_access_sends s
    WHERE s.customer_id = c.id AND s.status <> 'PREPARADO'
    ORDER BY s.prepared_at DESC, s.id DESC
    LIMIT 1
  ) aas ON true
  LEFT JOIN LATERAL (
    SELECT COUNT(*)::int AS attempts, MAX(s.prepared_at) AS last_prepared_at
    FROM customer_app_access_sends s
    WHERE s.customer_id = c.id
  ) aac ON true
`;

const APP_STATUS_SQL = `(CASE
    WHEN u.first_login_at IS NOT NULL THEN 'CUENTA_ACTIVADA'
    WHEN aas.status IN ('ENVIADO', 'ENTREGADO') THEN 'ACCESO_ENVIADO'
    WHEN aas.status = 'ERROR' THEN 'ERROR_ENVIO'
    ELSE 'SIN_ENVIAR'
  END)`;

const APP_ACCESS_COLUMNS = `
  ${APP_STATUS_SQL} AS app_status,
  u.first_login_at AS app_activated_at,
  aas.id AS app_last_send_id,
  aas.status AS app_last_send_status,
  aas.prepared_at AS app_last_prepared_at,
  aas.sent_at AS app_sent_at,
  aas.delivered_at AS app_delivered_at,
  aas.failed_at AS app_failed_at,
  aas.error_reason AS app_error_reason,
  COALESCE(aac.attempts, 0) AS app_attempts,
  CASE WHEN aac.last_prepared_at > COALESCE(aas.prepared_at, '-infinity'::timestamptz)
       THEN aac.last_prepared_at END AS app_pending_prepared_at
`;

module.exports = { APP_STATUSES, APP_ACCESS_JOINS, APP_STATUS_SQL, APP_ACCESS_COLUMNS };
