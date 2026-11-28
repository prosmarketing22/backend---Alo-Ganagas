const express = require('express');
const router = express.Router();
const osinergminController = require('../controllers/osinergminController');
const verificarToken = require('../middleware/authMiddleware');
const verificarRol = require('../middleware/verificarRol');
const uploadOsinergmin = require('../config/multerOsinergmin');

// Todas las rutas requieren autenticación y rol GERENTE
router.use(verificarToken);
router.use(verificarRol('GERENTE'));

// Listar documentos con paginación y búsqueda
router.get('/', osinergminController.getAll);

// Obtener documento por ID
router.get('/:id', osinergminController.getById);

// Ver (inline) o descargar (?download=1) el archivo, publicado u oculto
router.get('/:id/file', osinergminController.getFile);

// Subir nuevo documento
router.post('/', uploadOsinergmin.single('file'), osinergminController.create);

// Actualizar datos del documento (sin archivo)
router.put('/:id', osinergminController.update);

// Actualizar archivo del documento
router.put('/:id/file', uploadOsinergmin.single('file'), osinergminController.updateFile);

// Publicar/Ocultar documento
router.put('/:id/publish', osinergminController.togglePublish);

// Actualizar orden de visualización
router.put('/:id/order', osinergminController.updateOrder);

// Eliminar documento (soft delete)
router.delete('/:id', osinergminController.remove);

module.exports = router;
