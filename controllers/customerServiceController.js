const customerServiceModel = require('../models/customerServiceModel');

// ============================================================
// CUSTOMER SERVICE CONTROLLER - Horario de atención y contacto
// GET público (portal cliente / APK). PUT solo GERENTE.
// ============================================================

/**
 * GET /api/customer-service  (PUBLICO)
 * Horario semanal, números de contacto, estado actual (abierto/cerrado)
 * y reglas para programar pedidos.
 */
const getPublic = async (req, res) => {
  try {
    const settings = await customerServiceModel.getSettings();
    res.json({ success: true, data: customerServiceModel.buildPublicPayload(settings) });
  } catch (error) {
    console.error('Error al obtener horario de atención:', error);
    res.status(500).json({ success: false, error: 'Error al obtener el horario de atención' });
  }
};

/**
 * PUT /api/customer-service  (SOLO GERENTE)
 * Body: { schedule[7], phone_number, whatsapp_number, whatsapp_message, max_days_ahead }
 */
const update = async (req, res) => {
  try {
    const {
      schedule,
      phone_number,
      whatsapp_number,
      whatsapp_message = '',
      max_days_ahead
    } = req.body || {};

    const scheduleError = customerServiceModel.validateSchedule(schedule);
    if (scheduleError) {
      return res.status(400).json({ success: false, error: scheduleError });
    }

    const phone = customerServiceModel.sanitizePhone(phone_number);
    const whatsapp = customerServiceModel.sanitizePhone(whatsapp_number);

    if (!customerServiceModel.isValidPhone(phone)) {
      return res.status(400).json({ success: false, error: 'Ingresa un número de llamadas válido' });
    }
    if (!customerServiceModel.isValidPhone(whatsapp)) {
      return res.status(400).json({ success: false, error: 'Ingresa un número de WhatsApp válido' });
    }

    const message = String(whatsapp_message || '').trim();
    if (message.length > 300) {
      return res.status(400).json({ success: false, error: 'El mensaje de WhatsApp no debe exceder 300 caracteres' });
    }

    const days = Number(max_days_ahead);
    if (!Number.isInteger(days) || days < 1 || days > customerServiceModel.MAX_DAYS_AHEAD_LIMIT) {
      return res.status(400).json({
        success: false,
        error: `Los días para programar deben estar entre 1 y ${customerServiceModel.MAX_DAYS_AHEAD_LIMIT}`
      });
    }

    // Catálogo del portal y tiempo estimado de entrega: opcionales (si no llegan se conservan)
    const current = await customerServiceModel.getSettings();
    let catalog = current.catalog;
    if (req.body?.catalog !== undefined) {
      const catalogError = customerServiceModel.validateCatalog(req.body.catalog);
      if (catalogError) {
        return res.status(400).json({ success: false, error: catalogError });
      }
      catalog = customerServiceModel.normalizeCatalog(req.body.catalog);
    }

    let deliveryEta = current.delivery_eta;
    if (req.body?.delivery_eta !== undefined) {
      const etaMin = Number(req.body.delivery_eta?.min);
      const etaMax = Number(req.body.delivery_eta?.max);
      const etaError = customerServiceModel.validateDeliveryEta(etaMin, etaMax);
      if (etaError) {
        return res.status(400).json({ success: false, error: etaError });
      }
      deliveryEta = { min: etaMin, max: etaMax };
    }

    const settings = await customerServiceModel.updateSettings({
      schedule,
      phone_number: phone,
      whatsapp_number: whatsapp,
      whatsapp_message: message,
      max_days_ahead: days,
      catalog,
      delivery_eta: deliveryEta
    }, req.user?.id);

    res.json({
      success: true,
      message: 'Horario y canales de atención actualizados',
      data: customerServiceModel.buildPublicPayload(settings)
    });
  } catch (error) {
    console.error('Error al actualizar horario de atención:', error);
    res.status(500).json({ success: false, error: 'Error al actualizar el horario de atención' });
  }
};

module.exports = {
  getPublic,
  update
};
