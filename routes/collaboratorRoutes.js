const express = require('express');
const router = express.Router();
const collaboratorController = require('../controllers/collaboratorController');
const verificarToken = require('../middleware/authMiddleware');
const { verificarRoles } = require('../middleware/rolMiddleware');

router.get('/', verificarToken, verificarRoles('GERENTE', 'BASE'), collaboratorController.getAll);
router.get('/list', verificarToken, verificarRoles('GERENTE', 'BASE'), collaboratorController.list);
router.get('/deliverymen', verificarToken, verificarRoles('GERENTE', 'BASE', 'REPARTIDOR'), collaboratorController.getDeliverymen);
router.get('/birthdays', verificarToken, verificarRoles('GERENTE', 'BASE'), collaboratorController.getBirthdays);
router.get('/:id', verificarToken, verificarRoles('GERENTE', 'BASE'), collaboratorController.getById);
router.post('/', verificarToken, verificarRoles('GERENTE'), collaboratorController.create);
router.put('/:id', verificarToken, verificarRoles('GERENTE'), collaboratorController.update);
router.delete('/:id', verificarToken, verificarRoles('GERENTE'), collaboratorController.remove);

module.exports = router;
