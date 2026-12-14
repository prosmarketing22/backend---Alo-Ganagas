const appAccessModel = require('../models/appAccessModel');
const { notifyAccessChanged } = require('../services/appAccessNotifier');
const { PLACEHOLDERS, DEFAULT_TEMPLATE_BODY, DEFAULT_DOWNLOAD_URL } = require('../utils/appAccessTemplate');

// ============================================================
// ACCESO A LA APP POR WHATSAPP - controlador
// Gerencia: plantillas, enlace de descarga, envíos e historial general.
// Base / Recepción: envío y reenvío a clientes, estado de acceso e historial propio.
// ============================================================

const isPositiveInt = (value) => /^\d+$/.test(String(value)) && parseInt(value, 10) > 0;

/** Responde un error del modelo (con status) o un 500 genérico */
const handleError = (res, error, fallback) => {
  if (error.status) {
    return res.status(error.status).json({ success: false, error: error.message, code: error.code });
  }
  console.error(`${fallback}:`, error);
  return res.status(500).json({ success: false, error: fallback });
};

const isValidUrl = (value) => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
};

// ---------- Configuración (GERENTE) ----------

/** GET /api/app-access/settings — enlace de descarga + plantillas + marcadores */
const getSettings = async (req, res) => {
  try {
    const [settings, templates] = await Promise.all([
      appAccessModel.getSettings(),
      appAccessModel.listTemplates()
    ]);
    res.json({
      success: true,
      data: {
        ...settings,
        default_download_url: DEFAULT_DOWNLOAD_URL,
        suggested_body: DEFAULT_TEMPLATE_BODY,
        placeholders: PLACEHOLDERS,
        templates
      }
    });
  } catch (error) {
    handleError(res, error, 'Error al obtener la configuración del acceso a la App');
  }
};

/** PUT /api/app-access/settings  { download_url } */
const updateSettings = async (req, res) => {
  try {
    const downloadUrl = String(req.body?.download_url || '').trim();
    if (!downloadUrl || downloadUrl.length > 500 || !isValidUrl(downloadUrl)) {
      return res.status(400).json({ success: false, error: 'Ingresa un enlace de descarga válido (debe empezar con https://).' });
    }
    const data = await appAccessModel.updateSettings({ download_url: downloadUrl }, req.user?.id);
    res.json({ success: true, message: 'Enlace de descarga guardado.', data });
  } catch (error) {
    handleError(res, error, 'Error al guardar el enlace de descarga');
  }
};

/** POST /api/app-access/templates  { name, body, is_active } */
const createTemplate = async (req, res) => {
  try {
    const parsed = appAccessModel.validateTemplate(req.body);
    if (parsed.error) return res.status(400).json({ success: false, error: parsed.error });
    const data = await appAccessModel.createTemplate(parsed.data, req.user?.id);
    res.status(201).json({ success: true, message: 'Plantilla creada.', data });
  } catch (error) {
    handleError(res, error, 'Error al crear la plantilla');
  }
};

/** PUT /api/app-access/templates/:id  { name?, body?, is_active? } */
const updateTemplate = async (req, res) => {
  try {
    if (!isPositiveInt(req.params.id)) return res.status(400).json({ success: false, error: 'Plantilla no válida.' });
    const parsed = appAccessModel.validateTemplate(req.body, { partial: true });
    if (parsed.error) return res.status(400).json({ success: false, error: parsed.error });
    const data = await appAccessModel.updateTemplate(parseInt(req.params.id, 10), parsed.data, req.user?.id);
    res.json({ success: true, message: 'Plantilla guardada.', data });
  } catch (error) {
    handleError(res, error, 'Error al guardar la plantilla');
  }
};

/** PATCH /api/app-access/templates/:id/default */
const setDefaultTemplate = async (req, res) => {
  try {
    if (!isPositiveInt(req.params.id)) return res.status(400).json({ success: false, error: 'Plantilla no válida.' });
    const data = await appAccessModel.setDefaultTemplate(parseInt(req.params.id, 10), req.user?.id);
    res.json({ success: true, message: `"${data.name}" es ahora la plantilla predeterminada.`, data });
  } catch (error) {
    handleError(res, error, 'Error al cambiar la plantilla predeterminada');
  }
};

/** DELETE /api/app-access/templates/:id */
const deleteTemplate = async (req, res) => {
  try {
    if (!isPositiveInt(req.params.id)) return res.status(400).json({ success: false, error: 'Plantilla no válida.' });
    await appAccessModel.deleteTemplate(parseInt(req.params.id, 10));
    res.json({ success: true, message: 'Plantilla eliminada.' });
  } catch (error) {
    handleError(res, error, 'Error al eliminar la plantilla');
  }
};

// ---------- Envío (GERENTE y BASE) ----------

/** GET /api/app-access/customers/:id — datos para la ventana "Enviar acceso" */
const getCustomerAccess = async (req, res) => {
  try {
    if (!isPositiveInt(req.params.id)) return res.status(400).json({ success: false, error: 'Cliente no válido.' });
    const data = await appAccessModel.getCustomerAccess(parseInt(req.params.id, 10), req.user);
    if (!data) return res.status(404).json({ success: false, error: 'Cliente no encontrado.' });
    res.json({ success: true, data });
  } catch (error) {
    handleError(res, error, 'Error al obtener el acceso del cliente');
  }
};

/**
 * POST /api/app-access/customers/:id/prepare
 * { template_id, password_mode: KEEP|NEW|CUSTOM|NONE, custom_password?, phone? }
 */
const prepareSend = async (req, res) => {
  try {
    if (!isPositiveInt(req.params.id)) return res.status(400).json({ success: false, error: 'Cliente no válido.' });
    const { template_id, password_mode, custom_password, phone } = req.body || {};
    const data = await appAccessModel.prepareSend({
      customerId: parseInt(req.params.id, 10),
      templateId: template_id && isPositiveInt(template_id) ? parseInt(template_id, 10) : null,
      passwordMode: String(password_mode || '').toUpperCase(),
      customPassword: custom_password,
      phone,
      actor: req.user
    });
    notifyAccessChanged({ customerId: data.send.customer_id, reason: 'prepared', access: data.access, userId: req.user?.id });
    res.status(201).json({ success: true, data });
  } catch (error) {
    handleError(res, error, 'Error al preparar el mensaje de acceso');
  }
};

/** PATCH /api/app-access/sends/:id/status  { status: ENVIADO|ENTREGADO|ERROR, error_reason? } */
const confirmSend = async (req, res) => {
  try {
    if (!isPositiveInt(req.params.id)) return res.status(400).json({ success: false, error: 'Envío no válido.' });
    const data = await appAccessModel.confirmSend(
      parseInt(req.params.id, 10),
      { status: String(req.body?.status || '').toUpperCase(), errorReason: req.body?.error_reason },
      req.user
    );
    if (data.changed) {
      notifyAccessChanged({ customerId: data.send.customer_id, reason: 'confirmed', access: data.access, userId: req.user?.id });
    }
    res.json({ success: true, data });
  } catch (error) {
    handleError(res, error, 'Error al confirmar el envío');
  }
};

// ---------- Historial y resumen ----------

/** GET /api/app-access/sends — Gerencia: todos; Base: los suyos */
const listSends = async (req, res) => {
  try {
    const result = await appAccessModel.listSends(req.query, req.user);
    res.json({ success: true, ...result, scope: req.user?.role_code === 'GERENTE' ? 'all' : 'mine' });
  } catch (error) {
    handleError(res, error, 'Error al obtener el historial de envíos');
  }
};

/** GET /api/app-access/senders — usuarios que hicieron envíos (filtro de Gerencia) */
const listSenders = async (req, res) => {
  try {
    res.json({ success: true, data: await appAccessModel.listSenders() });
  } catch (error) {
    handleError(res, error, 'Error al obtener los usuarios');
  }
};

/** GET /api/app-access/summary */
const getSummary = async (req, res) => {
  try {
    res.json({ success: true, data: await appAccessModel.getSummary(req.user) });
  } catch (error) {
    handleError(res, error, 'Error al obtener el resumen de accesos');
  }
};

module.exports = {
  getSettings,
  updateSettings,
  createTemplate,
  updateTemplate,
  setDefaultTemplate,
  deleteTemplate,
  getCustomerAccess,
  prepareSend,
  confirmSend,
  listSends,
  listSenders,
  getSummary
};
