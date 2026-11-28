/**
 * Reevaluación periódica del riesgo de cobranza.
 * Los créditos se vencen con el paso de los días aunque nadie registre nada,
 * así que el motor corre cada hora (primera pasada al arrancar).
 */
const creditRiskService = require('./creditRiskService');

const INTERVAL_MS = 60 * 60 * 1000;
const FIRST_RUN_DELAY_MS = 20 * 1000;

let running = false;

const runOnce = async () => {
  if (running) return;
  running = true;
  try {
    const result = await creditRiskService.run();
    if (result.flagged.length || result.cleared.length) {
      console.log(
        `[CreditRisk] Evaluados ${result.evaluated}: ${result.flagged.length} marcado(s) en riesgo, ` +
        `${result.cleared.length} liberado(s)`
      );
    }
  } catch (error) {
    console.error('[CreditRisk] Error en la evaluación periódica:', error.message);
  } finally {
    running = false;
  }
};

const start = () => {
  setTimeout(runOnce, FIRST_RUN_DELAY_MS);
  setInterval(runOnce, INTERVAL_MS);
  console.log('[CreditRisk] Evaluación automática de riesgo de cobranza activa (cada hora)');
};

module.exports = { start, runOnce };
