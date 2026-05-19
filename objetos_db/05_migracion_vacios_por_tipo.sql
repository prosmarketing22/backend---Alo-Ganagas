-- ============================================================
-- MIGRACION: Envases vacios genericos por tipo
-- Ejecutar en AMBAS bases de datos: local y Railway
-- ============================================================

-- PASO 1: Crear tabla empty_container_stock
CREATE TABLE IF NOT EXISTS empty_container_stock (
  id SERIAL PRIMARY KEY,
  container_type VARCHAR(20) NOT NULL,
  warehouse_id INT NOT NULL REFERENCES warehouses(id),
  empty_stock INT NOT NULL DEFAULT 0,
  updated_at TIMESTAMP DEFAULT NOW(),
  UNIQUE(container_type, warehouse_id)
);
CREATE INDEX IF NOT EXISTS idx_ecs_type_warehouse ON empty_container_stock(container_type, warehouse_id);

-- PASO 2: Migrar datos existentes de product_warehouse_stock a empty_container_stock
INSERT INTO empty_container_stock (container_type, warehouse_id, empty_stock)
SELECT p.product_type, pws.warehouse_id, SUM(pws.empty_stock)
FROM product_warehouse_stock pws
JOIN products p ON pws.product_id = p.id
WHERE p.product_type IN ('BALON_GAS', 'BIDON_AGUA')
GROUP BY p.product_type, pws.warehouse_id
ON CONFLICT (container_type, warehouse_id) DO UPDATE
SET empty_stock = EXCLUDED.empty_stock;

-- PASO 3: Agregar container_type a customer_loans
ALTER TABLE customer_loans ADD COLUMN IF NOT EXISTS container_type VARCHAR(20);

UPDATE customer_loans cl
SET container_type = p.product_type
FROM products p
WHERE cl.product_id = p.id AND cl.container_type IS NULL;

-- Para loans huerfanos (por si acaso), usar BALON_GAS como default
UPDATE customer_loans SET container_type = 'BALON_GAS' WHERE container_type IS NULL;

ALTER TABLE customer_loans ALTER COLUMN container_type SET NOT NULL;
ALTER TABLE customer_loans ALTER COLUMN product_id DROP NOT NULL;

CREATE INDEX IF NOT EXISTS idx_cl_container_type ON customer_loans(container_type);

-- PASO 4: Agregar container_type a supplier_loans
ALTER TABLE supplier_loans ADD COLUMN IF NOT EXISTS container_type VARCHAR(20);

UPDATE supplier_loans sl
SET container_type = p.product_type
FROM products p
WHERE sl.product_id = p.id AND sl.container_type IS NULL;

UPDATE supplier_loans SET container_type = 'BALON_GAS' WHERE container_type IS NULL;

ALTER TABLE supplier_loans ALTER COLUMN container_type SET NOT NULL;
ALTER TABLE supplier_loans ALTER COLUMN product_id DROP NOT NULL;

CREATE INDEX IF NOT EXISTS idx_sl_container_type ON supplier_loans(container_type);

-- PASO 5: Eliminar empty_stock de products y product_warehouse_stock
ALTER TABLE products DROP COLUMN IF EXISTS empty_stock;
ALTER TABLE product_warehouse_stock DROP COLUMN IF EXISTS empty_stock;
