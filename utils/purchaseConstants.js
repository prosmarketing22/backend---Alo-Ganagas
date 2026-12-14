/**
 * Catálogos del módulo de compras a proveedores.
 * El frontend usa las mismas claves en src/utils/purchaseLabels.js.
 */

const DOCUMENT_TYPES = {
  FACTURA: 'Factura',
  BOLETA: 'Boleta',
  GUIA_REMISION: 'Guía de remisión',
  NOTA_VENTA: 'Nota de venta',
  RECIBO: 'Recibo',
  SIN_DOCUMENTO: 'Sin documento'
};

const PAYMENT_CONDITIONS = ['CONTADO', 'CREDITO'];

// Formas en que el negocio le paga al proveedor
const SUPPLIER_PAYMENT_METHODS = {
  EFECTIVO: 'Efectivo',
  TRANSFERENCIA: 'Transferencia',
  DEPOSITO: 'Depósito',
  YAPE: 'Yape',
  PLIN: 'Plin',
  CHEQUE: 'Cheque',
  OTRO: 'Otro'
};

// Código que agrupa las partes de un pago mixto (purchase_payments.batch_code).
const MIXED_BATCH_PREFIX = 'PM-';
// Pago al proveedor repartido entre sus compras pendientes (FIFO): una sola operación real,
// así que todas sus partes comparten el mismo comprobante.
const SUPPLIER_BATCH_PREFIX = 'PG-';

// Estados de pago (derivados de los pagos, nunca guardados)
const PAYMENT_STATUSES = ['PENDIENTE', 'PARCIAL', 'PAGADO', 'VENCIDO', 'ANULADA'];

const CONTAINER_TYPES = ['BALON_GAS', 'BIDON_AGUA'];

const MAX_CREDIT_DAYS = 365;
const DEFAULT_CREDIT_DAYS = 30;

const getDocumentLabel = (type, number) => {
  if (!type || type === 'SIN_DOCUMENTO') return number || null;
  const label = DOCUMENT_TYPES[type] || type;
  return number ? `${label} ${number}` : label;
};

module.exports = {
  DOCUMENT_TYPES,
  PAYMENT_CONDITIONS,
  SUPPLIER_PAYMENT_METHODS,
  MIXED_BATCH_PREFIX,
  SUPPLIER_BATCH_PREFIX,
  PAYMENT_STATUSES,
  CONTAINER_TYPES,
  MAX_CREDIT_DAYS,
  DEFAULT_CREDIT_DAYS,
  getDocumentLabel
};
