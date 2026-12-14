const express = require('express');
const router = express.Router();
const verificarToken = require('../middleware/authMiddleware');
const { verificarRoles } = require('../middleware/rolMiddleware');
const appAccessController = require('../controllers/appAccessController');

// ============================================================
// ACCESO A LA APP POR WHATSAPP
// No es una integración con WhatsApp: se abre WhatsApp con el mensaje escrito.
//
// Gerencia:          plantillas y enlace de descarga, envío individual,
//                    estados de todos los clientes, historial general.
// Base / Recepción:  envío y reenvío individual, estado de acceso de los
//                    clientes e historial de sus propios envíos.
// ============================================================

const manager = [verificarToken, verificarRoles('GERENTE')];
const staff = [verificarToken, verificarRoles('GERENTE', 'BASE')];

// Configuración (solo Gerencia)
router.get('/settings', ...manager, appAccessController.getSettings);
router.put('/settings', ...manager, appAccessController.updateSettings);
router.post('/templates', ...manager, appAccessController.createTemplate);
router.put('/templates/:id', ...manager, appAccessController.updateTemplate);
router.patch('/templates/:id/default', ...manager, appAccessController.setDefaultTemplate);
router.delete('/templates/:id', ...manager, appAccessController.deleteTemplate);

// Envío (Gerencia y Base)
router.get('/summary', ...staff, appAccessController.getSummary);
router.get('/sends', ...staff, appAccessController.listSends);
router.get('/senders', ...manager, appAccessController.listSenders);
router.get('/customers/:id', ...staff, appAccessController.getCustomerAccess);
router.post('/customers/:id/prepare', ...staff, appAccessController.prepareSend);
router.patch('/sends/:id/status', ...staff, appAccessController.confirmSend);

module.exports = router;
