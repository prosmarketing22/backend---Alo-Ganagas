const customerCreditModel = require('../models/customerCreditModel');
const cashRegisterModel = require('../models/cashRegisterModel');
const pool = require('../config/db');
const path = require('path');
const s3Service = require('../services/s3Service');

/**
 * Obtener todas las transacciones de crédito
 */
const getAll = async (req, res) => {
  try {
    const filters = {
      page: req.query.page,
      limit: req.query.limit,
      customer_id: req.query.customer_id,
      transaction_type: req.query.transaction_type,
      origin: req.query.origin,
      date_from: req.query.date_from,
      date_to: req.query.date_to,
      status: req.query.status
    };

    const result = await customerCreditModel.getAll(filters);
    res.json({ success: true, ...result });
  } catch (error) {
    console.error('Error en getAll credits:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener transacción por ID
 */
const getById = async (req, res) => {
  try {
    const { id } = req.params;
    const transaction = await customerCreditModel.getById(id);

    if (!transaction) {
      return res.status(404).json({ success: false, message: 'Transacción no encontrada' });
    }

    res.json({ success: true, data: transaction });
  } catch (error) {
    console.error('Error en getById credit:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener historial de crédito de un cliente
 */
const getByCustomer = async (req, res) => {
  try {
    const { customerId } = req.params;
    const filters = {
      page: req.query.page,
      limit: req.query.limit
    };

    const result = await customerCreditModel.getByCustomer(customerId, filters);
    res.json({ success: true, ...result });
  } catch (error) {
    console.error('Error en getByCustomer credits:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener clientes con deuda pendiente
 */
const getCustomersWithDebt = async (req, res) => {
  try {
    const filters = {
      page: req.query.page,
      limit: req.query.limit,
      search: req.query.search,
      has_debt_only: req.query.has_debt_only !== 'false',
      order_by: req.query.order_by
    };

    const result = await customerCreditModel.getCustomersWithDebt(filters);
    res.json({ success: true, ...result });
  } catch (error) {
    console.error('Error en getCustomersWithDebt:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener resumen de créditos para dashboard
 */
const getSummary = async (req, res) => {
  try {
    const summary = await customerCreditModel.getSummary();
    res.json({ success: true, data: summary });
  } catch (error) {
    console.error('Error en getSummary credits:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Registrar pago/abono de deuda
 * Si collected_by apunta a un repartidor con caja abierta, registra el ingreso en su caja
 */
const registerPayment = async (req, res) => {
  try {
    const { customer_id, amount, payment_method, description, collected_by, mixed_payment_details } = req.body;
    const userId = req.user?.id;

    // Validaciones
    if (!customer_id) {
      return res.status(400).json({ success: false, message: 'Debe especificar el cliente' });
    }

    if (!amount || parseFloat(amount) <= 0) {
      return res.status(400).json({ success: false, message: 'Debe especificar un monto válido' });
    }

    if (!payment_method) {
      return res.status(400).json({ success: false, message: 'Debe especificar el método de pago' });
    }

    // Procesar voucher si existe - subir a S3
    let voucherPath = null;
    if (req.file) {
      const timestamp = Date.now();
      const ext = path.extname(req.file.originalname);
      const filename = `credit_${customer_id}_${timestamp}${ext}`;
      const key = `credit_vouchers/${filename}`;
      await s3Service.uploadFile(key, req.file.buffer, req.file.mimetype);
      voucherPath = `/uploads/${key}`;
    }

    // Si se especifica collected_by, usarlo; sino usar el usuario logueado
    const collectedByUserId = collected_by || userId;

    // Parsear mixed_payment_details si viene como string
    let parsedMixedDetails = null;
    if (mixed_payment_details) {
      parsedMixedDetails = typeof mixed_payment_details === 'string'
        ? JSON.parse(mixed_payment_details)
        : mixed_payment_details;
    }

    // Verificar si el cobrador tiene caja abierta
    let cashRegisterId = null;
    if (collectedByUserId) {
      const cashRegisterQuery = `
        SELECT id FROM cash_registers
        WHERE user_id = $1 AND register_status = 'ABIERTA' AND status = 'active'
        LIMIT 1
      `;
      const cashRegisterResult = await pool.query(cashRegisterQuery, [collectedByUserId]);
      if (cashRegisterResult.rows.length > 0) {
        cashRegisterId = cashRegisterResult.rows[0].id;
      }
    }

    // Si hay caja abierta, usar transacción para asegurar consistencia
    if (cashRegisterId) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        const result = await customerCreditModel.createPayment({
          customer_id,
          amount: parseFloat(amount),
          payment_method,
          voucher_path: voucherPath,
          description,
          collected_by: collectedByUserId,
          user_id: userId
        }, client);

        // Registrar ingreso en la caja del repartidor
        if (payment_method === 'MIXTO' && parsedMixedDetails && Array.isArray(parsedMixedDetails)) {
          for (const payment of parsedMixedDetails) {
            if (parseFloat(payment.amount) > 0) {
              await cashRegisterModel.registerCreditCollection(
                cashRegisterId,
                payment.method,
                parseFloat(payment.amount),
                client
              );
            }
          }
        } else {
          await cashRegisterModel.registerCreditCollection(
            cashRegisterId,
            payment_method,
            parseFloat(amount),
            client
          );
        }

        await client.query('COMMIT');

        res.json({
          success: true,
          message: 'Pago registrado exitosamente',
          data: result
        });
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    } else {
      // Sin caja abierta, solo registrar el pago
      const result = await customerCreditModel.createPayment({
        customer_id,
        amount: parseFloat(amount),
        payment_method,
        voucher_path: voucherPath,
        description,
        collected_by: collectedByUserId,
        user_id: userId
      });

      res.json({
        success: true,
        message: 'Pago registrado exitosamente',
        data: result
      });
    }
  } catch (error) {
    console.error('Error en registerPayment:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Registrar ajuste manual de crédito (solo GERENTE)
 */
const registerAdjustment = async (req, res) => {
  try {
    const { customer_id, amount, adjustment_type, description } = req.body;
    const userId = req.user?.id;

    // Validaciones
    if (!customer_id) {
      return res.status(400).json({ success: false, message: 'Debe especificar el cliente' });
    }

    if (!amount || parseFloat(amount) <= 0) {
      return res.status(400).json({ success: false, message: 'Debe especificar un monto válido' });
    }

    if (!adjustment_type || !['add', 'subtract'].includes(adjustment_type)) {
      return res.status(400).json({ success: false, message: 'Tipo de ajuste inválido. Use "add" o "subtract"' });
    }

    const result = await customerCreditModel.createAdjustment({
      customer_id,
      amount: parseFloat(amount),
      adjustment_type,
      description,
      user_id: userId
    });

    res.json({
      success: true,
      message: 'Ajuste registrado exitosamente',
      data: result
    });
  } catch (error) {
    console.error('Error en registerAdjustment:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Validar si cliente puede usar crédito
 */
const validateCreditLimit = async (req, res) => {
  try {
    const { customerId } = req.params;
    const { amount } = req.query;

    if (!amount) {
      return res.status(400).json({ success: false, message: 'Debe especificar el monto' });
    }

    const validation = await customerCreditModel.validateCreditLimit(customerId, parseFloat(amount));
    res.json({ success: true, data: validation });
  } catch (error) {
    console.error('Error en validateCreditLimit:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

// ============================================
// ENDPOINTS PARA REPARTIDOR
// ============================================

/**
 * Autoasignar cobro (repartidor)
 */
const assignToMe = async (req, res) => {
  try {
    const { customerId } = req.params;
    const userId = req.user?.id;

    const assignment = await customerCreditModel.assignCollection(parseInt(customerId), userId);
    res.json({
      success: true,
      message: 'Cobro asignado exitosamente',
      data: assignment
    });
  } catch (error) {
    console.error('Error en assignToMe:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * Obtener mis asignaciones de cobro (repartidor)
 */
const getMyAssignments = async (req, res) => {
  try {
    const userId = req.user?.id;
    const { status } = req.query;

    const assignments = await customerCreditModel.getMyAssignments(userId, { status });
    res.json({ success: true, data: assignments });
  } catch (error) {
    console.error('Error en getMyAssignments:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Completar asignación de cobro (repartidor)
 */
const completeAssignment = async (req, res) => {
  try {
    const { id } = req.params;
    const { amount, payment_method, notes, fise_dni, mixed_payment_details } = req.body;
    const userId = req.user?.id;

    // Validaciones
    if (!amount || parseFloat(amount) <= 0) {
      return res.status(400).json({ success: false, message: 'Debe especificar un monto válido' });
    }

    if (!payment_method) {
      return res.status(400).json({ success: false, message: 'Debe especificar el método de pago' });
    }

    // Procesar vouchers (uno o varios archivos) - subir a S3
    const voucherPaths = {};
    if (req.files && req.files.length > 0) {
      for (const file of req.files) {
        const timestamp = Date.now();
        const ext = path.extname(file.originalname);
        const methodName = file.fieldname.replace('voucher_', '') || payment_method;
        const filename = `assignment_${id}_${methodName}_${timestamp}${ext}`;
        const key = `credit_vouchers/${filename}`;
        await s3Service.uploadFile(key, file.buffer, file.mimetype);
        voucherPaths[methodName] = `/uploads/${key}`;
      }
    }

    // Determinar voucher_path principal
    let voucherPath = null;
    if (payment_method === 'MIXTO') {
      if (Object.keys(voucherPaths).length > 0) {
        voucherPath = JSON.stringify(voucherPaths);
      }
    } else {
      voucherPath = voucherPaths[payment_method] || Object.values(voucherPaths)[0] || null;
    }

    // Parsear mixed_payment_details si viene como string
    let parsedMixedDetails = null;
    if (mixed_payment_details) {
      parsedMixedDetails = typeof mixed_payment_details === 'string'
        ? JSON.parse(mixed_payment_details)
        : mixed_payment_details;
    }

    const result = await customerCreditModel.completeAssignment(
      parseInt(id),
      {
        amount: parseFloat(amount),
        payment_method,
        voucher_path: voucherPath,
        notes,
        fise_dni: fise_dni || null,
        mixed_payment_details: parsedMixedDetails
      },
      userId
    );

    res.json({
      success: true,
      message: 'Cobro completado exitosamente',
      data: result
    });
  } catch (error) {
    console.error('Error en completeAssignment:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * Cancelar asignación de cobro (repartidor)
 */
const cancelAssignment = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;

    const result = await customerCreditModel.cancelAssignment(parseInt(id), userId);
    res.json({
      success: true,
      message: 'Asignación cancelada',
      data: result
    });
  } catch (error) {
    console.error('Error en cancelAssignment:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * Obtener asignaciones de un cliente
 */
const getAssignmentsByCustomer = async (req, res) => {
  try {
    const { customerId } = req.params;
    const assignments = await customerCreditModel.getAssignmentsByCustomer(parseInt(customerId));
    res.json({ success: true, data: assignments });
  } catch (error) {
    console.error('Error en getAssignmentsByCustomer:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

// ============================================
// ENDPOINTS PARA BASE
// ============================================

/**
 * Registrar cobro asignándolo a un repartidor (Base)
 * Requiere que el repartidor tenga caja abierta
 */
const registerCollectionForDeliverer = async (req, res) => {
  try {
    const { customer_id, amount, payment_method, deliverer_id, description, mixed_payment_details } = req.body;
    const userId = req.user?.id;

    // Validaciones
    if (!customer_id) {
      return res.status(400).json({ success: false, message: 'Debe especificar el cliente' });
    }

    if (!amount || parseFloat(amount) <= 0) {
      return res.status(400).json({ success: false, message: 'Debe especificar un monto válido' });
    }

    if (!payment_method) {
      return res.status(400).json({ success: false, message: 'Debe especificar el método de pago' });
    }

    if (!deliverer_id) {
      return res.status(400).json({ success: false, message: 'Debe especificar el repartidor' });
    }

    // Procesar voucher si existe - subir a S3
    let voucherPath = null;
    if (req.file) {
      const timestamp = Date.now();
      const ext = path.extname(req.file.originalname);
      const filename = `base_collection_${customer_id}_${timestamp}${ext}`;
      const key = `credit_vouchers/${filename}`;
      await s3Service.uploadFile(key, req.file.buffer, req.file.mimetype);
      voucherPath = `/uploads/${key}`;
    }

    // Parsear mixed_payment_details si viene como string
    let parsedMixedDetails = null;
    if (mixed_payment_details) {
      parsedMixedDetails = typeof mixed_payment_details === 'string'
        ? JSON.parse(mixed_payment_details)
        : mixed_payment_details;
    }

    const result = await customerCreditModel.registerCollectionForDeliverer({
      customer_id,
      amount: parseFloat(amount),
      payment_method,
      voucher_path: voucherPath,
      description,
      deliverer_id,
      mixed_payment_details: parsedMixedDetails
    }, userId);

    res.json({
      success: true,
      message: 'Cobro registrado exitosamente',
      data: result
    });
  } catch (error) {
    console.error('Error en registerCollectionForDeliverer:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

module.exports = {
  // Consultas
  getAll,
  getById,
  getByCustomer,
  getCustomersWithDebt,
  getSummary,

  // Operaciones
  registerPayment,
  registerAdjustment,
  validateCreditLimit,

  // Repartidor
  assignToMe,
  getMyAssignments,
  completeAssignment,
  cancelAssignment,
  getAssignmentsByCustomer,

  // Base
  registerCollectionForDeliverer
};
