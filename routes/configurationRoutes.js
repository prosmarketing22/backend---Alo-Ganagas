const express = require('express');
const router = express.Router();
const verificarToken = require('../middleware/authMiddleware');
const configurationController = require('../controllers/configurationController');

router.get('/list', configurationController.getAllSimple);

router.get('/value/:key', configurationController.getValue);

router.get('/key/:key', configurationController.getByKey);

router.get('/:id', configurationController.getById);

router.get('/', configurationController.getAll);

router.post('/', verificarToken, configurationController.create);

router.put('/key/:key', verificarToken, configurationController.updateByKey);

router.put('/:id', verificarToken, configurationController.update);

router.delete('/:id', verificarToken, configurationController.remove);

module.exports = router;
