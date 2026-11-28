const osinergminModel = require('../models/osinergminModel');
const path = require('path');
const s3Service = require('../services/s3Service');
const { streamOsinergminFile } = require('../utils/osinergminFiles');

/**
 * Obtener todos los documentos OSINERGMIN (con paginación y búsqueda)
 */
const getAll = async (req, res) => {
  try {
    const { page = 1, limit = 10, search = '' } = req.query;

    const result = await osinergminModel.getAll(
      parseInt(page),
      parseInt(limit),
      search
    );

    res.json({ success: true, ...result });
  } catch (error) {
    console.error('Error en getAll OSINERGMIN:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * Obtener documento por ID
 */
const getById = async (req, res) => {
  try {
    const { id } = req.params;

    const document = await osinergminModel.getById(id);

    if (!document) {
      return res.status(404).json({
        success: false,
        message: 'Documento no encontrado'
      });
    }

    res.json({ success: true, data: document });
  } catch (error) {
    console.error('Error en getById OSINERGMIN:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * Ver (inline) o descargar (?download=1) el archivo de un documento.
 * Gerencia ve también los documentos ocultos (no publicados).
 */
const getFile = async (req, res) => {
  try {
    const document = await osinergminModel.getById(req.params.id);
    if (!document) {
      return res.status(404).json({ success: false, message: 'Documento no encontrado' });
    }
    const disposition = req.query.download === '1' ? 'attachment' : 'inline';
    await streamOsinergminFile(res, document, disposition);
  } catch (error) {
    console.error('Error en getFile OSINERGMIN:', error);
    if (!res.headersSent) res.status(500).json({ success: false, error: 'Error al obtener el archivo' });
  }
};

/**
 * Subir archivo OSINERGMIN a S3 y retornar la key
 */
const uploadOsinergminFile = async (file) => {
  const timestamp = Date.now();
  const ext = path.extname(file.originalname);
  const baseName = path.basename(file.originalname, ext).replace(/[^a-zA-Z0-9_-]/g, '_');
  const filename = `osinergmin_${timestamp}_${baseName}${ext}`;
  const key = `OSINERGMIN/${filename}`;
  await s3Service.uploadFile(key, file.buffer, file.mimetype);
  return key;
};

/**
 * Crear documento (subir archivo)
 */
const create = async (req, res) => {
  try {
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'Usuario no autenticado'
      });
    }

    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: 'No se proporcionó ningún archivo'
      });
    }

    const { title, description, display_order = 0, is_published = false } = req.body;

    if (!title) {
      return res.status(400).json({
        success: false,
        message: 'El título es obligatorio'
      });
    }

    // Subir a S3
    const s3Key = await uploadOsinergminFile(req.file);

    const data = {
      title,
      description: description || '',
      file_name: req.file.originalname,
      file_path: s3Key,
      file_type: req.file.mimetype,
      file_size: req.file.size,
      display_order: parseInt(display_order),
      is_published: is_published === 'true' || is_published === true,
      created_by: userId
    };

    const newDocument = await osinergminModel.create(data);

    res.status(201).json({
      success: true,
      data: newDocument,
      message: 'Documento subido exitosamente'
    });
  } catch (error) {
    console.error('Error en create OSINERGMIN:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * Actualizar datos del documento (sin archivo)
 */
const update = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'Usuario no autenticado'
      });
    }

    const { title, description, display_order } = req.body;

    const data = {};
    if (title !== undefined) data.title = title;
    if (description !== undefined) data.description = description;
    if (display_order !== undefined) data.display_order = parseInt(display_order);

    if (Object.keys(data).length === 0) {
      return res.status(400).json({
        success: false,
        message: 'No se proporcionaron datos para actualizar'
      });
    }

    const updatedDocument = await osinergminModel.update(id, data, userId);

    if (!updatedDocument) {
      return res.status(404).json({
        success: false,
        message: 'Documento no encontrado'
      });
    }

    res.json({
      success: true,
      data: updatedDocument,
      message: 'Documento actualizado exitosamente'
    });
  } catch (error) {
    console.error('Error en update OSINERGMIN:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * Actualizar archivo del documento
 */
const updateFile = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'Usuario no autenticado'
      });
    }

    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: 'No se proporcionó ningún archivo'
      });
    }

    // Obtener documento actual para eliminar archivo antiguo de S3
    const currentDocument = await osinergminModel.getById(id);

    if (!currentDocument) {
      return res.status(404).json({
        success: false,
        message: 'Documento no encontrado'
      });
    }

    // Subir nuevo archivo a S3
    const s3Key = await uploadOsinergminFile(req.file);

    const fileData = {
      file_name: req.file.originalname,
      file_path: s3Key,
      file_type: req.file.mimetype,
      file_size: req.file.size
    };

    const updatedDocument = await osinergminModel.updateFile(id, fileData, userId);

    // Eliminar archivo antiguo de S3
    if (currentDocument.file_path) {
      const oldKey = s3Service.pathToKey(currentDocument.file_path);
      if (oldKey) await s3Service.deleteFile(oldKey);
    }

    res.json({
      success: true,
      data: updatedDocument,
      message: 'Archivo actualizado exitosamente'
    });
  } catch (error) {
    console.error('Error en updateFile OSINERGMIN:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * Eliminar documento (soft delete + eliminar archivo de S3)
 */
const remove = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'Usuario no autenticado'
      });
    }

    // Obtener documento antes de eliminar
    const document = await osinergminModel.getById(id);

    if (!document) {
      return res.status(404).json({
        success: false,
        message: 'Documento no encontrado'
      });
    }

    // Soft delete en BD
    await osinergminModel.remove(id, userId);

    // Eliminar archivo de S3
    if (document.file_path) {
      const key = s3Service.pathToKey(document.file_path);
      if (key) await s3Service.deleteFile(key);
    }

    res.json({
      success: true,
      message: 'Documento eliminado exitosamente'
    });
  } catch (error) {
    console.error('Error en remove OSINERGMIN:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * Publicar/Ocultar documento
 */
const togglePublish = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;
    const { is_published } = req.body;

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'Usuario no autenticado'
      });
    }

    if (is_published === undefined) {
      return res.status(400).json({
        success: false,
        message: 'El campo is_published es obligatorio'
      });
    }

    const updatedDocument = await osinergminModel.togglePublish(
      id,
      is_published,
      userId
    );

    if (!updatedDocument) {
      return res.status(404).json({
        success: false,
        message: 'Documento no encontrado'
      });
    }

    res.json({
      success: true,
      data: updatedDocument,
      message: `Documento ${is_published ? 'publicado' : 'ocultado'} exitosamente`
    });
  } catch (error) {
    console.error('Error en togglePublish OSINERGMIN:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * Actualizar orden de visualización
 */
const updateOrder = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;
    const { display_order } = req.body;

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'Usuario no autenticado'
      });
    }

    if (display_order === undefined) {
      return res.status(400).json({
        success: false,
        message: 'El campo display_order es obligatorio'
      });
    }

    const updatedDocument = await osinergminModel.updateOrder(
      id,
      parseInt(display_order),
      userId
    );

    if (!updatedDocument) {
      return res.status(404).json({
        success: false,
        message: 'Documento no encontrado'
      });
    }

    res.json({
      success: true,
      data: updatedDocument,
      message: 'Orden actualizado exitosamente'
    });
  } catch (error) {
    console.error('Error en updateOrder OSINERGMIN:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

module.exports = {
  getAll,
  getById,
  getFile,
  create,
  update,
  updateFile,
  remove,
  togglePublish,
  updateOrder
};
