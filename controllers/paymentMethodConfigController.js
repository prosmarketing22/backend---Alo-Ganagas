const paymentMethodConfigModel = require('../models/paymentMethodConfigModel');
const path = require('path');
const s3Service = require('../services/s3Service');

/**
 * Obtener todas las configuraciones de métodos de pago
 */
const getAllConfigs = async (req, res) => {
  try {
    const configs = await paymentMethodConfigModel.getAll();
    res.json({
      success: true,
      data: configs
    });
  } catch (error) {
    console.error('Error getting payment method configs:', error);
    res.status(500).json({
      success: false,
      message: 'Error al obtener configuraciones de métodos de pago',
      error: error.message
    });
  }
};

/**
 * Obtener configuración por tipo
 */
const getConfigByType = async (req, res) => {
  try {
    const { type } = req.params;
    const validTypes = ['YAPE', 'PLIN', 'TRANSFERENCIA', 'VALE_FISE'];

    if (!validTypes.includes(type.toUpperCase())) {
      return res.status(400).json({
        success: false,
        message: 'Tipo de método de pago inválido'
      });
    }

    const config = await paymentMethodConfigModel.getByType(type.toUpperCase());

    if (!config) {
      return res.status(404).json({
        success: false,
        message: 'Configuración no encontrada'
      });
    }

    res.json({
      success: true,
      data: config
    });
  } catch (error) {
    console.error('Error getting config by type:', error);
    res.status(500).json({
      success: false,
      message: 'Error al obtener configuración',
      error: error.message
    });
  }
};

/**
 * Obtener métodos de pago activos (para repartidores)
 */
const getActivePaymentMethods = async (req, res) => {
  try {
    const methods = await paymentMethodConfigModel.getActivePaymentMethods();
    res.json({
      success: true,
      data: methods
    });
  } catch (error) {
    console.error('Error getting active payment methods:', error);
    res.status(500).json({
      success: false,
      message: 'Error al obtener métodos de pago activos',
      error: error.message
    });
  }
};

/**
 * Activar/Desactivar método de pago
 */
const toggleMethodActive = async (req, res) => {
  try {
    const { id } = req.params;
    const { is_active } = req.body;
    const userId = req.user?.id || 1;

    if (typeof is_active !== 'boolean') {
      return res.status(400).json({
        success: false,
        message: 'El campo is_active es requerido y debe ser boolean'
      });
    }

    const result = await paymentMethodConfigModel.toggleActive(id, is_active, userId);

    if (!result) {
      return res.status(404).json({
        success: false,
        message: 'Configuración no encontrada'
      });
    }

    res.json({
      success: true,
      message: `Método de pago ${is_active ? 'activado' : 'desactivado'} correctamente`,
      data: result
    });
  } catch (error) {
    console.error('Error toggling payment method:', error);
    res.status(500).json({
      success: false,
      message: 'Error al actualizar método de pago',
      error: error.message
    });
  }
};

/**
 * Actualizar configuración de billetera móvil (Yape/Plin)
 */
const updateMobileWalletConfig = async (req, res) => {
  try {
    const { configId } = req.params;
    const { phone_number, holder_name, qr_image_path } = req.body;
    const userId = req.user?.id || 1;

    const result = await paymentMethodConfigModel.updateMobileWallet(
      configId,
      { phone_number, holder_name, qr_image_path },
      userId
    );

    res.json({
      success: true,
      message: 'Configuración de billetera actualizada correctamente',
      data: result
    });
  } catch (error) {
    console.error('Error updating mobile wallet config:', error);
    res.status(500).json({
      success: false,
      message: 'Error al actualizar configuración de billetera',
      error: error.message
    });
  }
};

/**
 * Crear cuenta bancaria
 */
const createBankAccount = async (req, res) => {
  try {
    const { configId } = req.params;
    const { bank_name, account_type, account_number, cci_number, holder_name, holder_dni } = req.body;
    const userId = req.user?.id || 1;

    // Validaciones
    if (!bank_name || !account_type || !account_number || !holder_name) {
      return res.status(400).json({
        success: false,
        message: 'Campos requeridos: bank_name, account_type, account_number, holder_name'
      });
    }

    const validAccountTypes = ['AHORROS', 'CORRIENTE'];
    if (!validAccountTypes.includes(account_type)) {
      return res.status(400).json({
        success: false,
        message: 'Tipo de cuenta inválido. Use: AHORROS o CORRIENTE'
      });
    }

    const result = await paymentMethodConfigModel.createBankAccount(
      configId,
      { bank_name, account_type, account_number, cci_number, holder_name, holder_dni },
      userId
    );

    res.status(201).json({
      success: true,
      message: 'Cuenta bancaria creada correctamente',
      data: result
    });
  } catch (error) {
    console.error('Error creating bank account:', error);
    res.status(500).json({
      success: false,
      message: 'Error al crear cuenta bancaria',
      error: error.message
    });
  }
};

/**
 * Actualizar cuenta bancaria
 */
const updateBankAccount = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id || 1;

    // Verificar que existe
    const existing = await paymentMethodConfigModel.getBankAccountById(id);
    if (!existing) {
      return res.status(404).json({
        success: false,
        message: 'Cuenta bancaria no encontrada'
      });
    }

    const result = await paymentMethodConfigModel.updateBankAccount(id, req.body, userId);

    res.json({
      success: true,
      message: 'Cuenta bancaria actualizada correctamente',
      data: result
    });
  } catch (error) {
    console.error('Error updating bank account:', error);
    res.status(500).json({
      success: false,
      message: 'Error al actualizar cuenta bancaria',
      error: error.message
    });
  }
};

/**
 * Eliminar cuenta bancaria
 */
const deleteBankAccount = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id || 1;

    const result = await paymentMethodConfigModel.deleteBankAccount(id, userId);

    if (!result) {
      return res.status(404).json({
        success: false,
        message: 'Cuenta bancaria no encontrada'
      });
    }

    res.json({
      success: true,
      message: 'Cuenta bancaria eliminada correctamente'
    });
  } catch (error) {
    console.error('Error deleting bank account:', error);
    res.status(500).json({
      success: false,
      message: 'Error al eliminar cuenta bancaria',
      error: error.message
    });
  }
};

/**
 * Subir imagen QR
 * Sobrescribe la imagen anterior (no mantiene historial)
 */
const uploadQrImage = async (req, res) => {
  try {
    const { configId } = req.params;
    const userId = req.user?.id || 1;

    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: 'No se ha proporcionado ninguna imagen'
      });
    }

    // Eliminar imágenes anteriores en S3 con otras extensiones
    const extensions = ['.jpg', '.jpeg', '.png', '.webp'];
    const currentExt = path.extname(req.file.originalname).toLowerCase();
    for (const ext of extensions) {
      if (ext !== currentExt) {
        await s3Service.deleteFile(`qr/qr-${configId}${ext}`);
      }
    }

    // Subir a S3
    const filename = `qr-${configId}${currentExt}`;
    const key = `qr/${filename}`;
    await s3Service.uploadFile(key, req.file.buffer, req.file.mimetype);

    const qrImagePath = `/uploads/${key}`;

    // Actualizar en la base de datos
    const result = await paymentMethodConfigModel.updateMobileWallet(
      configId,
      { qr_image_path: qrImagePath },
      userId
    );

    res.json({
      success: true,
      message: 'Imagen QR subida correctamente',
      data: {
        qr_image_path: qrImagePath,
        ...result
      }
    });
  } catch (error) {
    console.error('Error uploading QR image:', error);
    res.status(500).json({
      success: false,
      message: 'Error al subir imagen QR',
      error: error.message
    });
  }
};

module.exports = {
  getAllConfigs,
  getConfigByType,
  getActivePaymentMethods,
  toggleMethodActive,
  updateMobileWalletConfig,
  createBankAccount,
  updateBankAccount,
  deleteBankAccount,
  uploadQrImage
};
