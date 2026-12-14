const pool = require('../config/db');
const productModel = require('../models/productModel');

const ALLOWED_STATUSES = ['active', 'inactive'];

/**
 * Activar / desactivar un producto (solo GERENTE).
 * Cambia únicamente el estado: a diferencia de PUT /products/:id, no reescribe el stock
 * del almacén principal, así un producto con stock en varios almacenes no se descuadra.
 */
const setStatus = async (req, res) => {
  const { id } = req.params;
  const { status } = req.body || {};

  if (!ALLOWED_STATUSES.includes(status)) {
    return res.status(400).json({
      success: false,
      error: 'Estado inválido: debe ser "active" o "inactive"'
    });
  }

  const client = await pool.connect();
  try {
    const existing = await productModel.getById(id);
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Producto no encontrado' });
    }

    const message = status === 'active' ? 'Producto activado' : 'Producto desactivado';
    if (existing.status === status) {
      return res.json({ success: true, data: existing, message });
    }

    await client.query('BEGIN');
    await client.query(
      `UPDATE products
          SET status = $1, user_id_modification = $2, date_time_modification = NOW()
        WHERE id = $3`,
      [status, req.user?.id || null, id]
    );
    // Mismo estado en sus filas de stock por almacén (solo el estado, nunca las cantidades)
    await client.query(
      'UPDATE product_warehouse_stock SET status = $1, updated_at = NOW() WHERE product_id = $2',
      [status, id]
    );
    await client.query('COMMIT');

    const product = await productModel.getById(id);
    res.json({ success: true, data: product, message });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Error en setStatus product:', error);
    res.status(500).json({ success: false, error: 'Error al cambiar el estado del producto' });
  } finally {
    client.release();
  }
};

module.exports = { setStatus };
