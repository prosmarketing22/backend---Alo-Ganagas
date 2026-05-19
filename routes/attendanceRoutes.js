const express = require('express');
const router = express.Router();
const attendanceController = require('../controllers/attendanceController');
const verificarToken = require('../middleware/authMiddleware');
const { verificarRoles } = require('../middleware/rolMiddleware');

router.get('/', verificarToken, verificarRoles('GERENTE', 'BASE'), attendanceController.getAll);
router.get('/today', verificarToken, verificarRoles('GERENTE', 'BASE'), attendanceController.getToday);
router.get('/collaborators-today', verificarToken, verificarRoles('GERENTE', 'BASE'), attendanceController.getCollaboratorsToday);
router.get('/history-summary', verificarToken, verificarRoles('GERENTE', 'BASE'), attendanceController.getHistorySummary);
router.get('/years-tree', verificarToken, verificarRoles('GERENTE', 'BASE'), attendanceController.getYearsTree);
router.get('/years/:year/months', verificarToken, verificarRoles('GERENTE', 'BASE'), attendanceController.getMonthsByYear);
router.get('/years/:year/months/:month/days', verificarToken, verificarRoles('GERENTE', 'BASE'), attendanceController.getDaysByYearMonth);
router.get('/by-year-month', verificarToken, verificarRoles('GERENTE', 'BASE'), attendanceController.getByYearMonth);
router.get('/by-date/:date', verificarToken, verificarRoles('GERENTE', 'BASE'), attendanceController.getByDate);
router.get('/user/:userId', verificarToken, verificarRoles('GERENTE', 'BASE'), attendanceController.getByUser);
router.get('/summary', verificarToken, verificarRoles('GERENTE', 'BASE'), attendanceController.getSummary);
router.get('/day-status', verificarToken, verificarRoles('GERENTE', 'BASE'), attendanceController.getDayStatus);
router.post('/check-in', verificarToken, verificarRoles('GERENTE', 'BASE'), attendanceController.checkIn);
router.post('/mark', verificarToken, verificarRoles('GERENTE', 'BASE'), attendanceController.markAttendance);
router.post('/mark-all-present', verificarToken, verificarRoles('GERENTE', 'BASE'), attendanceController.markAllPresent);
router.post('/close-day', verificarToken, verificarRoles('GERENTE', 'BASE'), attendanceController.closeDayAttendance);
router.post('/reopen-day', verificarToken, verificarRoles('GERENTE', 'BASE'), attendanceController.reopenDayAttendance);

module.exports = router;
