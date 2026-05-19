const express = require('express');
const router = express.Router();
const customerLoanController = require('../controllers/customerLoanController');
const verificarToken = require('../middleware/authMiddleware');

router.get('/', verificarToken, customerLoanController.getAll);
router.get('/summary', verificarToken, customerLoanController.getSummary);
router.get('/grouped', verificarToken, customerLoanController.getGroupedByCustomer);
router.get('/customer/:id', verificarToken, customerLoanController.getByCustomer);
router.get('/:id', verificarToken, customerLoanController.getById);
router.get('/:id/returns', verificarToken, customerLoanController.getReturnsHistory);
router.post('/', verificarToken, customerLoanController.create);
router.put('/:id/return', verificarToken, customerLoanController.registerReturn);

module.exports = router;
