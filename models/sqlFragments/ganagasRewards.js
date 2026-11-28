/**
 * ============================================================
 * CLASIFICACIÓN DE MOVIMIENTOS DE LA BILLETERA GANAGAS
 * Fuente única para saber QUÉ es cada movimiento de ganagas_movements:
 * el concepto (tipo de bono), el origen de la recompensa y su naturaleza
 * contable. Lo usan el reporte de utilidad y cualquier vista que necesite
 * separar bonos otorgados, bonos utilizados y reintegros.
 *
 * Los importes SIEMPRE salen del registro real (gm.amount). Aquí solo se
 * clasifica; no existe ningún monto fijo.
 *
 * Tratamiento contable (devengado):
 *  - BONO       Recompensa otorgada: es el costo del programa y se reconoce
 *               cuando se otorga (monto > 0). Un monto < 0 es una reversión o
 *               ajuste a la baja y disminuye ese costo en el período en que ocurre.
 *  - USO        Canje del saldo como medio de pago en un pedido. NO es un gasto
 *               nuevo: el costo ya se reconoció al otorgarse (evita la doble deducción).
 *  - REINTEGRO  Devolución del saldo canjeado en un pedido que se anuló o eliminó.
 *               Revierte un USO, tampoco es un bono nuevo.
 * ============================================================
 */

/** Orígenes de la recompensa (para analizar su impacto económico) */
const REWARD_ORIGINS = {
  COMPRA_PROPIA: 'Compra propia',
  REFERIDO: 'Referido',
  FIDELIDAD: 'Fidelidad',
  PROMOCIONAL: 'Promocional',
  AJUSTE: 'Ajuste u otro'
};

/** Orígenes que Gerencia puede asignar a un ajuste manual de saldo */
const MANUAL_REWARD_ORIGINS = ['AJUSTE', 'PROMOCIONAL', 'FIDELIDAD'];

/**
 * Conceptos (tipo de bono). `origin: 'MANUAL'` = el origen lo eligió Gerencia
 * al registrar el ajuste (ganagas_movements.reward_origin), por defecto AJUSTE.
 */
const REWARD_CONCEPTS = {
  BONO_COMPRA: { label: 'Bono por compra propia', origin: 'COMPRA_PROPIA', kind: 'BONO' },
  COMISION_REFERIDO: { label: 'Comisión por compra de referido', origin: 'REFERIDO', kind: 'BONO' },
  PATROCINIO: { label: 'Bono patrocinio (1.ª compra de referido)', origin: 'REFERIDO', kind: 'BONO' },
  DIEZ_REFERIDOS: { label: 'Bono por 10 referidos activos', origin: 'REFERIDO', kind: 'BONO' },
  CUMPLEANOS: { label: 'Bono de cumpleaños', origin: 'FIDELIDAD', kind: 'BONO' },
  LEALTAD: { label: 'Bono de lealtad', origin: 'FIDELIDAD', kind: 'BONO' },
  MANTENIMIENTO: { label: 'Bono de mantenimiento', origin: 'FIDELIDAD', kind: 'BONO' },
  AJUSTE_MANUAL: { label: 'Ajuste manual de saldo', origin: 'MANUAL', kind: 'BONO' },
  USO_SALDO: { label: 'Canje de saldo en pedido', origin: null, kind: 'USO' },
  REINTEGRO: { label: 'Reintegro por pedido anulado', origin: null, kind: 'REINTEGRO' }
};

/**
 * Concepto del movimiento (alias `gm`).
 * BONO_ARRANQUE agrupa tres recompensas distintas en el sistema de compensación
 * (services/compensacionService.js): la compra propia, la comisión recurrente al
 * patrocinador (lleva related_customer_id) y el bono de cumpleaños (se identifica
 * por su descripción, igual que en compensacionService y ganagasModel).
 * Un AJUSTE_MANUAL positivo con pedido es el reintegro automático de saldo al
 * anular / eliminar un pedido (orderModel); sin pedido es un ajuste de Gerencia.
 */
const REWARD_CONCEPT_SQL = `
  CASE
    WHEN gm.bonus_type = 'USO_SALDO' THEN 'USO_SALDO'
    WHEN gm.bonus_type = 'AJUSTE_MANUAL' AND gm.order_id IS NOT NULL AND gm.amount > 0 THEN 'REINTEGRO'
    WHEN gm.bonus_type = 'AJUSTE_MANUAL' THEN 'AJUSTE_MANUAL'
    WHEN gm.bonus_type = 'BONO_REFERIDO' THEN 'PATROCINIO'
    WHEN gm.bonus_type = 'BONO_10_REFERIDOS' THEN 'DIEZ_REFERIDOS'
    WHEN gm.bonus_type = 'BONO_LEALTAD' THEN 'LEALTAD'
    WHEN gm.bonus_type = 'BONO_MANTENIMIENTO' THEN 'MANTENIMIENTO'
    WHEN gm.description ILIKE '%cumplea%' THEN 'CUMPLEANOS'
    WHEN gm.related_customer_id IS NOT NULL THEN 'COMISION_REFERIDO'
    ELSE 'BONO_COMPRA'
  END`;

const sqlList = (values) => values.map(v => `'${v}'`).join(', ');

const conceptsWhere = (predicate) => Object.keys(REWARD_CONCEPTS).filter(key => predicate(REWARD_CONCEPTS[key]));

/** Origen a partir del concepto (columna `concept`, alias `gm` para el origen manual) */
const rewardOriginSql = (conceptColumn) => {
  const byOrigin = Object.keys(REWARD_ORIGINS)
    .map(origin => ({ origin, concepts: conceptsWhere(c => c.origin === origin) }))
    .filter(group => group.concepts.length > 0)
    .map(group => `WHEN ${conceptColumn} IN (${sqlList(group.concepts)}) THEN '${group.origin}'`)
    .join('\n    ');
  const manual = conceptsWhere(c => c.origin === 'MANUAL');
  return `
  CASE
    ${byOrigin}
    WHEN ${conceptColumn} IN (${sqlList(manual)}) THEN COALESCE(gm.reward_origin, 'AJUSTE')
    ELSE NULL
  END`;
};

/** Naturaleza contable a partir del concepto: BONO | USO | REINTEGRO */
const rewardKindSql = (conceptColumn) => `
  CASE
    WHEN ${conceptColumn} IN (${sqlList(conceptsWhere(c => c.kind === 'USO'))}) THEN 'USO'
    WHEN ${conceptColumn} IN (${sqlList(conceptsWhere(c => c.kind === 'REINTEGRO'))}) THEN 'REINTEGRO'
    ELSE 'BONO'
  END`;

/**
 * Movimientos de la billetera ya clasificados (cuerpo de un CTE).
 * Incluye los anulados (status <> 1) para conservar el historial; los cálculos
 * deben filtrar `status = 1`.
 * Columnas: id, customer_id, bonus_type, amount, order_id, related_customer_id,
 * description, status, registered_at, concept, origin, kind.
 */
const WALLET_MOVEMENTS_SQL = `
  SELECT
    gm.id,
    gm.customer_id,
    gm.bonus_type,
    gm.amount,
    gm.order_id,
    gm.related_customer_id,
    gm.description,
    COALESCE(gm.status, 1) AS status,
    gm.date_time_register AS registered_at,
    wc.concept,
    ${rewardOriginSql('wc.concept')} AS origin,
    ${rewardKindSql('wc.concept')} AS kind
  FROM ganagas_movements gm
  CROSS JOIN LATERAL (SELECT ${REWARD_CONCEPT_SQL} AS concept) wc
`;

module.exports = {
  REWARD_ORIGINS,
  REWARD_CONCEPTS,
  MANUAL_REWARD_ORIGINS,
  REWARD_CONCEPT_SQL,
  WALLET_MOVEMENTS_SQL
};
