/**
 * Tipos (categorías) de producto: products.product_type y brands.product_type.
 * Fuente única del backend para validaciones, la migración del CHECK y los reportes.
 *
 *   BALON_GAS       Gas GLP               envase retornable (balón)
 *   BIDON_AGUA      Bidones de agua       envase retornable (bidón)
 *   ACCESORIO       Accesorios de cocina  sin envase, se vende por unidad de medida
 *   LIMPIEZA_HOGAR  Limpieza del hogar    sin envase, se vende por unidad de medida
 *
 * Los productos sin envase (ACCESORIO, LIMPIEZA_HOGAR) mueven stock con `quantity`
 * (admite decimales según su unidad) y nunca generan vacíos ni préstamos de envase.
 */

const PRODUCT_TYPES = ['BALON_GAS', 'BIDON_AGUA', 'ACCESORIO', 'LIMPIEZA_HOGAR'];

const PRODUCT_TYPE_LABELS = {
  BALON_GAS: 'Gas GLP',
  BIDON_AGUA: 'Bidones de agua',
  ACCESORIO: 'Accesorios de cocina',
  LIMPIEZA_HOGAR: 'Limpieza del hogar'
};

/** Con envase retornable (stock de llenos/vacíos, préstamos al cliente y al proveedor). */
const CONTAINER_PRODUCT_TYPES = ['BALON_GAS', 'BIDON_AGUA'];

/** Sin envase: se venden por unidad de medida (products.unit_id). */
const UNIT_PRODUCT_TYPES = ['ACCESORIO', 'LIMPIEZA_HOGAR'];

const isValidProductType = (type) => PRODUCT_TYPES.includes(type);
const isUnitProductType = (type) => UNIT_PRODUCT_TYPES.includes(type);

module.exports = {
  PRODUCT_TYPES,
  PRODUCT_TYPE_LABELS,
  CONTAINER_PRODUCT_TYPES,
  UNIT_PRODUCT_TYPES,
  isValidProductType,
  isUnitProductType
};
