const express = require('express');
const router = express.Router();
const verificarToken = require('../middleware/authMiddleware');
const { verificarRoles } = require('../middleware/rolMiddleware');
const tutorialController = require('../controllers/tutorialController');
const { uploadTutorialFiles, cleanupTutorialFiles } = require('../config/multerTutorials');
const { LIMITS } = require('../utils/tutorialMedia');

// ============================================================
// VIDEOTUTORIALES Y BENEFICIOS
// - Lectura: cualquier usuario con sesión (el cliente en su App;
//   Gerencia también, para la vista previa).
// - Administración: solo GERENTE.
// ============================================================

// Sube el video/PDF y la portada a temporales; un error de archivo responde 400 en JSON
const withTutorialFiles = (req, res, next) => {
  uploadTutorialFiles(req, res, async (err) => {
    if (!err) return next();
    await cleanupTutorialFiles(req);
    const message = err.code === 'LIMIT_FILE_SIZE'
      ? `El archivo supera el máximo de ${LIMITS.video / (1024 * 1024)} MB.`
      : (err.message || 'No se pudo recibir el archivo');
    return res.status(400).json({ success: false, message, error: message });
  });
};

const gerente = [verificarToken, verificarRoles('GERENTE')];

// Cliente
router.get('/', verificarToken, tutorialController.getCatalog);
router.post('/:id/view', verificarToken, tutorialController.registerView);

// Gerencia: catálogo completo
router.get('/admin', ...gerente, tutorialController.getAdminCatalog);

// Gerencia: secciones
router.post('/admin/sections', ...gerente, tutorialController.createSection);
router.put('/admin/sections/order', ...gerente, tutorialController.reorderSections);
router.put('/admin/sections/:id', ...gerente, tutorialController.updateSection);
router.patch('/admin/sections/:id/active', ...gerente, tutorialController.setSectionActive);
router.delete('/admin/sections/:id', ...gerente, tutorialController.deleteSection);

// Gerencia: contenidos (multipart: campos + "media" + "cover")
router.post('/admin/items', ...gerente, withTutorialFiles, tutorialController.createItem);
router.put('/admin/items/order', ...gerente, tutorialController.reorderItems);
router.put('/admin/items/:id', ...gerente, withTutorialFiles, tutorialController.updateItem);
router.patch('/admin/items/:id/active', ...gerente, tutorialController.setItemActive);
router.delete('/admin/items/:id', ...gerente, tutorialController.deleteItem);

module.exports = router;
