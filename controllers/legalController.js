const legalModel = require('../models/legalModel');

// ============================================================
// LEGAL CONTROLLER - Politica de Privacidad y Terminos de Uso
// Lectura PUBLICA (sin auth). Edicion solo GERENTE.
// ============================================================

const isValidType = (type) => legalModel.DOC_TYPES.includes(type);

/**
 * GET /api/legal  (PUBLICO)
 * Devuelve ambos documentos.
 */
const getAllPublic = async (req, res) => {
  try {
    const documents = await legalModel.getAll();
    res.json({ success: true, data: documents });
  } catch (error) {
    console.error('Error al obtener documentos legales:', error);
    res.status(500).json({ success: false, error: 'Error al obtener documentos legales' });
  }
};

/**
 * GET /api/legal/:type  (PUBLICO)
 * type = 'privacy' | 'terms'
 */
const getPublic = async (req, res) => {
  try {
    const { type } = req.params;

    if (!isValidType(type)) {
      return res.status(400).json({
        success: false,
        error: `Tipo inválido. Use uno de: ${legalModel.DOC_TYPES.join(', ')}`
      });
    }

    const document = await legalModel.getByType(type);

    if (!document) {
      return res.status(404).json({ success: false, error: 'Documento no encontrado' });
    }

    res.json({ success: true, data: document });
  } catch (error) {
    console.error('Error al obtener documento legal:', error);
    res.status(500).json({ success: false, error: 'Error al obtener documento legal' });
  }
};

/**
 * PUT /api/legal/:type  (SOLO GERENTE)
 * Body: { title, content }
 */
const update = async (req, res) => {
  try {
    const { type } = req.params;
    const { title, content } = req.body;

    if (!isValidType(type)) {
      return res.status(400).json({
        success: false,
        error: `Tipo inválido. Use uno de: ${legalModel.DOC_TYPES.join(', ')}`
      });
    }

    if (typeof content !== 'string' || content.trim().length === 0) {
      return res.status(400).json({ success: false, error: 'El contenido no puede estar vacío' });
    }

    if (title && title.length > 150) {
      return res.status(400).json({ success: false, error: 'El título no debe exceder 150 caracteres' });
    }

    const document = await legalModel.upsert(type, { title, content }, req.user?.id);

    res.json({
      success: true,
      message: 'Documento actualizado exitosamente',
      data: document
    });
  } catch (error) {
    console.error('Error al actualizar documento legal:', error);
    res.status(500).json({ success: false, error: 'Error al actualizar documento legal' });
  }
};

module.exports = {
  getAllPublic,
  getPublic,
  update
};
