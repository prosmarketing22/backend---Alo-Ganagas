const customerKitchenBalloonModel = require('../models/customerKitchenBalloonModel');
const customerModel = require('../models/customerModel');

// ============================================================
// BALONES QUE USA EL CLIENTE, POR COCINA
// Lectura: GERENTE y BASE · Edición: solo GERENTE (ver customerRoutes)
// ============================================================

const parseCustomerId = (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ success: false, error: 'Cliente inválido' });
    return null;
  }
  return id;
};

/** Cocinas configuradas + balones que se pueden elegir */
const getByCustomer = async (req, res) => {
  const customerId = parseCustomerId(req, res);
  if (!customerId) return;
  try {
    const customer = await customerModel.getById(customerId);
    if (!customer) return res.status(404).json({ success: false, error: 'Cliente no encontrado' });

    const [kitchens, options] = await Promise.all([
      customerKitchenBalloonModel.getByCustomer(customerId),
      customerKitchenBalloonModel.getBalloonOptions()
    ]);
    res.json({
      success: true,
      data: {
        kitchens,
        options,
        limits: {
          max_rows: customerKitchenBalloonModel.MAX_ROWS,
          kitchen_name_max: customerKitchenBalloonModel.KITCHEN_NAME_MAX
        }
      }
    });
  } catch (error) {
    console.error('Error al obtener los balones por cocina del cliente:', error);
    res.status(500).json({ success: false, error: 'Error al obtener los balones que usa el cliente' });
  }
};

/** Guarda la lista completa: [{ kitchen_name, product_id }] */
const replace = async (req, res) => {
  const customerId = parseCustomerId(req, res);
  if (!customerId) return;
  try {
    const kitchens = await customerKitchenBalloonModel.replaceForCustomer(customerId, req.body?.kitchens, req.user);
    res.json({ success: true, message: 'Balones por cocina guardados', data: { kitchens } });
  } catch (error) {
    if (error.status === 400 || error.status === 404) {
      return res.status(error.status).json({ success: false, error: error.message });
    }
    console.error('Error al guardar los balones por cocina del cliente:', error);
    res.status(500).json({ success: false, error: 'Error al guardar los balones que usa el cliente' });
  }
};

module.exports = { getByCustomer, replace };
