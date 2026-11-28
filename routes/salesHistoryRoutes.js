const express = require('express');
const router = express.Router();
const salesHistoryController = require('../controllers/salesHistoryController');
const verificarToken = require('../middleware/authMiddleware');
const { verificarRoles } = require('../middleware/rolMiddleware');

router.get('/history', verificarToken, verificarRoles('GERENTE', 'BASE'), salesHistoryController.getHistory);
router.get('/stats', verificarToken, verificarRoles('GERENTE', 'BASE'), salesHistoryController.getStats);
router.get('/summary', verificarToken, verificarRoles('GERENTE', 'BASE'), salesHistoryController.getSummary);
router.get('/export', verificarToken, verificarRoles('GERENTE', 'BASE'), salesHistoryController.exportData);
router.get('/:id', verificarToken, verificarRoles('GERENTE', 'BASE'), salesHistoryController.getDetailById);

module.exports = router;
