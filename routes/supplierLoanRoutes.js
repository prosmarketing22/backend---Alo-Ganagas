const express = require('express');
const router = express.Router();
const supplierLoanController = require('../controllers/supplierLoanController');
const verificarToken = require('../middleware/authMiddleware');

router.get('/', verificarToken, supplierLoanController.getAll);
router.get('/summary', verificarToken, supplierLoanController.getSummary);
router.get('/grouped', verificarToken, supplierLoanController.getGroupedBySupplier);
router.get('/supplier/:id', verificarToken, supplierLoanController.getBySupplier);
router.get('/:id', verificarToken, supplierLoanController.getById);
router.post('/', verificarToken, supplierLoanController.create);
router.put('/:id/return', verificarToken, supplierLoanController.registerReturn);

module.exports = router;
