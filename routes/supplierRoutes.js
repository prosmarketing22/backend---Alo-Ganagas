const express = require('express');
const router = express.Router();
const verificarToken = require('../middleware/authMiddleware');
const supplierController = require('../controllers/supplierController');

router.get('/', supplierController.list);
router.get('/ruc/:ruc', supplierController.getByRuc);
router.get('/:id', supplierController.getById);

router.use(verificarToken);

router.post('/', supplierController.create);
router.put('/:id', supplierController.update);
router.delete('/:id', supplierController.remove);

module.exports = router;
