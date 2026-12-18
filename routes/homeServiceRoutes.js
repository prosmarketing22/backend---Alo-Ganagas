const express = require('express');
const multer = require('multer');
const router = express.Router();
const controller = require('../controllers/homeServiceController');
const verificarToken = require('../middleware/authMiddleware');
const { verificarRoles } = require('../middleware/rolMiddleware');

// ============================================================
// SERVICIOS A DOMICILIO (Mantenimiento y Reparación · Lavado de Cocina)  →  /api/home-services
//   /client/*   App del cliente (solicitar y consultar)
//   /worker/*   App del repartidor (servicios disponibles, mis servicios, atención)
//   resto       Gerencia y Base (tarifas, costos y habilitación: solo GERENTE)
// ============================================================

// Fotos (cliente al solicitar, repartidor antes/después): en memoria y luego a S3.
// Se comprimen en el celular antes de subir; el límite es solo una red de seguridad.
const uploadPhoto = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (['image/jpeg', 'image/jpg', 'image/png', 'image/webp'].includes(file.mimetype)) return cb(null, true);
    const error = new Error('Solo se permiten imágenes (JPG, PNG o WEBP)');
    error.status = 400;
    cb(error, false);
  }
}).single('photo');

router.use(verificarToken);

// ---------- Cliente ----------
router.get('/client/catalog', verificarRoles('CLIENTE'), controller.clientCatalog);
router.get('/client/requests', verificarRoles('CLIENTE'), controller.clientList);
router.get('/client/requests/:id', verificarRoles('CLIENTE'), controller.clientDetail);
router.post('/client/requests', verificarRoles('CLIENTE'), uploadPhoto, controller.clientCreate);
router.post('/client/requests/:id/accept', verificarRoles('CLIENTE'), controller.clientAccept);
router.post('/client/requests/:id/cancel', verificarRoles('CLIENTE'), controller.clientCancel);

// ---------- Repartidor ----------
router.get('/worker/counters', verificarRoles('REPARTIDOR'), controller.workerCounters);
router.get('/worker/items-catalog', verificarRoles('REPARTIDOR'), controller.itemsCatalog);
router.get('/worker/requests', verificarRoles('REPARTIDOR'), controller.workerList);
router.get('/worker/requests/:id', verificarRoles('REPARTIDOR'), controller.workerDetail);
router.post('/worker/requests/:id/accept', verificarRoles('REPARTIDOR'), controller.workerAccept);
router.post('/worker/requests/:id/return', verificarRoles('REPARTIDOR'), controller.workerReturn);
router.post('/worker/requests/:id/confirm-attention', verificarRoles('REPARTIDOR'), controller.workerConfirmAttention);
router.post('/worker/requests/:id/on-the-way', verificarRoles('REPARTIDOR'), controller.workerOnTheWay);
router.post('/worker/requests/:id/arrived', verificarRoles('REPARTIDOR'), controller.workerArrived);
router.post('/worker/requests/:id/start', verificarRoles('REPARTIDOR'), controller.workerStart);
router.post('/worker/requests/:id/photos', verificarRoles('REPARTIDOR'), uploadPhoto, controller.workerAddPhoto);
router.delete('/worker/requests/:id/photos', verificarRoles('REPARTIDOR'), controller.workerRemovePhoto);
router.post('/worker/requests/:id/items', verificarRoles('REPARTIDOR'), controller.workerAddItem);
router.post('/worker/requests/:id/items/:itemId/void', verificarRoles('REPARTIDOR'), controller.workerVoidItem);
router.post('/worker/requests/:id/finish', verificarRoles('REPARTIDOR'), controller.workerFinish);

// ---------- Configuración (tarifas, costos, habilitación) ----------
router.get('/settings', verificarRoles('GERENTE', 'BASE'), controller.getSettings);
router.put('/settings', verificarRoles('GERENTE'), controller.updateSettings);
router.get('/technicians', verificarRoles('GERENTE', 'BASE'), controller.technicians);
router.put('/technicians/:userId', verificarRoles('GERENTE'), controller.updateTechnician);
router.get('/items-catalog', verificarRoles('GERENTE', 'BASE'), controller.itemsCatalog);

// ---------- Gerencia / Base ----------
router.get('/workers', verificarRoles('GERENTE', 'BASE'), controller.workers);
router.get('/reports', verificarRoles('GERENTE'), controller.reports);
router.get('/customers/:customerId', verificarRoles('GERENTE', 'BASE'), controller.customerHistory);
router.post('/payments/:paymentId/void', verificarRoles('GERENTE'), controller.voidPayment);

router.get('/', verificarRoles('GERENTE', 'BASE'), controller.list);
router.post('/', verificarRoles('GERENTE', 'BASE'), controller.create);
router.get('/:id', verificarRoles('GERENTE', 'BASE'), controller.detail);
router.post('/:id/evaluate', verificarRoles('GERENTE', 'BASE'), controller.evaluate);
router.put('/:id/price', verificarRoles('GERENTE', 'BASE'), controller.setPrice);
router.post('/:id/confirm', verificarRoles('GERENTE', 'BASE'), controller.confirm);
router.put('/:id/schedule', verificarRoles('GERENTE', 'BASE'), controller.schedule);
router.put('/:id/details', verificarRoles('GERENTE', 'BASE'), controller.details);
router.post('/:id/cancel', verificarRoles('GERENTE', 'BASE'), controller.cancel);
router.put('/:id/notes', verificarRoles('GERENTE', 'BASE'), controller.notes);
router.put('/:id/costs', verificarRoles('GERENTE'), controller.costs);
router.post('/:id/items', verificarRoles('GERENTE', 'BASE'), controller.staffAddItem);
router.post('/:id/items/:itemId/decision', verificarRoles('GERENTE', 'BASE'), controller.decideItem);
router.post('/:id/items/:itemId/void', verificarRoles('GERENTE', 'BASE'), controller.staffVoidItem);
router.post('/:id/payments', verificarRoles('GERENTE', 'BASE'), controller.registerPayment);

module.exports = router;
