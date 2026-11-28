// ============================================================
// CONSTANTES DEL PERFIL COMERCIAL DEL CLIENTE
// Comportamiento de pago, condición de pago, días de crédito y
// etiquetas usadas por el historial de modificaciones.
// ============================================================

const PAYMENT_BEHAVIORS = ['PUNTUAL', 'DEMORA', 'RIESGO'];
const DEFAULT_PAYMENT_BEHAVIOR = 'PUNTUAL';

const PAYMENT_BEHAVIOR_LABELS = {
  PUNTUAL: 'Pago puntual',
  DEMORA: 'Pago con demora',
  RIESGO: 'Riesgo de cobranza'
};

// Días de crédito sugeridos al pasar un cliente a "Crédito"
const DEFAULT_CREDIT_DAYS = 15;
const MAX_CREDIT_DAYS = 365;

// Umbral (días de atraso) a partir del cual una deuda vencida es riesgo de cobranza
const RISK_OVERDUE_DAYS = 30;

const ROLE_LABELS = {
  GERENTE: 'Gerencia',
  BASE: 'Base',
  REPARTIDOR: 'Repartidor',
  CLIENTE: 'Cliente'
};

const CUSTOMER_TYPE_LABELS = {
  PERSONA_NATURAL: 'Persona natural',
  NEGOCIO: 'Negocio'
};

const LOYALTY_LABELS = {
  BRONCE: 'Bronce',
  PLATA: 'Plata',
  ORO: 'Oro'
};

const STATUS_LABELS = {
  active: 'Activo',
  inactive: 'Inactivo',
  deleted: 'Eliminado'
};

/**
 * Solo Gerencia califica el comportamiento de pago. Base y Repartidor lo ven.
 */
const canEditPaymentBehavior = (roleCode) => roleCode === 'GERENTE';

const isValidPaymentBehavior = (value) => PAYMENT_BEHAVIORS.includes(value);

/**
 * Condición de pago derivada: un cliente es "a crédito" si tiene límite configurado.
 */
const getPaymentCondition = (creditLimit) =>
  (parseFloat(creditLimit) || 0) > 0 ? 'CREDITO' : 'CONTADO';

module.exports = {
  PAYMENT_BEHAVIORS,
  DEFAULT_PAYMENT_BEHAVIOR,
  PAYMENT_BEHAVIOR_LABELS,
  DEFAULT_CREDIT_DAYS,
  MAX_CREDIT_DAYS,
  RISK_OVERDUE_DAYS,
  ROLE_LABELS,
  CUSTOMER_TYPE_LABELS,
  LOYALTY_LABELS,
  STATUS_LABELS,
  canEditPaymentBehavior,
  isValidPaymentBehavior,
  getPaymentCondition
};
