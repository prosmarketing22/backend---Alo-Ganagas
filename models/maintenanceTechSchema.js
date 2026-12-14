const pool = require('../config/db');

/**
 * Migración automática del REGISTRO TÉCNICO DE MANTENIMIENTO (formulario del repartidor).
 *
 * - maintenance_service_types   Tipos de servicio configurables por el GERENTE (Preventivo, Correctivo,
 *                               Instalación, Inspección…). Cada tipo define qué pide el formulario
 *                               (diagnóstico, repuestos, fotos) y tiene UN solo checklist (JSONB).
 * - maintenance_settings        Fila única con los catálogos del formulario: tipos de problema,
 *                               origen de la falla, tipos de equipo y almacén de repuestos.
 * - customer_equipment          Equipos del cliente (cocina, terma…) para el historial por equipo y
 *                               para saber si un equipo quedó fuera de uso.
 * - maintenance_service_parts   Repuestos usados (accesorios del catálogo) con precio de venta y costo
 *                               congelados (subtotal = precio de venta × cantidad) y el movimiento de
 *                               inventario (SALIDA) que generaron.
 * - maintenance_services        Columnas nuevas: tipo, equipo, diagnóstico, checklist respondido,
 *                               seguridad, conformidad del cliente y seguimiento.
 *
 * Todo es aditivo (IF NOT EXISTS): no modifica ni borra datos existentes.
 */

// Preguntas del checklist: texto libre, marcar una u otra, lista desplegable. Nada más.
const CHECKLIST_ITEM_TYPES = ['TEXT', 'CHOICE', 'SELECT'];
// Modo de una sección del formulario según el tipo de servicio.
const FIELD_MODES = ['REQUIRED', 'OPTIONAL', 'HIDDEN'];
const PHOTO_SLOTS = ['ANTES', 'PROBLEMA', 'DESPUES'];
const SEVERITIES = ['LEVE', 'MODERADO', 'GRAVE', 'CRITICO'];
const RESULTS = ['OK', 'CON_DEFECTO', 'INOPERATIVO'];
const TYPE_ICONS = ['wrench', 'tools', 'gear', 'clipboard', 'flame', 'shield'];

const DEFAULT_SETTINGS = {
  problem_types: [
    'Fuga de gas', 'Manguera deteriorada', 'Regulador defectuoso', 'Válvula defectuosa',
    'Quemador obstruido', 'Llama irregular', 'Encendido defectuoso', 'Conexión floja', 'Otro'
  ],
  failure_origins: [
    'Desgaste', 'Mala instalación', 'Mal uso', 'Falta de mantenimiento',
    'Golpe o daño externo', 'Defecto de fábrica', 'Otro'
  ],
  equipment_types: [
    'Cocina', 'Terma a gas', 'Calentador', 'Instalación de gas', 'Balón y regulador', 'Horno', 'Otro'
  ]
};

const item = (id, label, type, options = [], required = true) => ({ id, label, type, options, required });

const DEFAULT_TYPES = [
  {
    code: 'PREVENTIVO',
    name: 'Preventivo',
    description: 'Revisión periódica para evitar fallas.',
    icon: 'wrench',
    sort_order: 1,
    diagnosis_mode: 'OPTIONAL',
    parts_enabled: true,
    photo_rules: { ANTES: 'REQUIRED', PROBLEMA: 'HIDDEN', DESPUES: 'REQUIRED' },
    checklist: [
      item('prev-manguera', 'Estado de la manguera', 'SELECT', ['Bueno', 'Regular', 'Malo']),
      item('prev-regulador', '¿Regulador en buen estado?', 'CHOICE', ['Sí', 'No']),
      item('prev-fugas', '¿Prueba de fugas sin novedad?', 'CHOICE', ['Sí', 'No']),
      item('prev-obs', 'Observaciones', 'TEXT', [], false)
    ]
  },
  {
    code: 'CORRECTIVO',
    name: 'Correctivo',
    description: 'Reparación de una falla reportada.',
    icon: 'tools',
    sort_order: 2,
    diagnosis_mode: 'REQUIRED',
    parts_enabled: true,
    photo_rules: { ANTES: 'REQUIRED', PROBLEMA: 'REQUIRED', DESPUES: 'REQUIRED' },
    checklist: [
      item('corr-falla', '¿Se eliminó la falla?', 'CHOICE', ['Sí', 'No']),
      item('corr-hermeticidad', '¿Prueba de hermeticidad realizada?', 'CHOICE', ['Sí', 'No'])
    ]
  },
  {
    code: 'INSTALACION',
    name: 'Instalación',
    description: 'Instalación de equipo o punto de gas.',
    icon: 'gear',
    sort_order: 3,
    diagnosis_mode: 'HIDDEN',
    parts_enabled: true,
    photo_rules: { ANTES: 'REQUIRED', PROBLEMA: 'HIDDEN', DESPUES: 'REQUIRED' },
    checklist: [
      item('inst-fugas', '¿Prueba de fugas realizada?', 'CHOICE', ['Sí', 'No']),
      item('inst-ventilacion', '¿Ventilación adecuada?', 'CHOICE', ['Sí', 'No']),
      item('inst-uso', '¿Se explicó el uso seguro al cliente?', 'CHOICE', ['Sí', 'No'])
    ]
  },
  {
    code: 'INSPECCION',
    name: 'Inspección',
    description: 'Verificación del estado de la instalación.',
    icon: 'clipboard',
    sort_order: 4,
    diagnosis_mode: 'OPTIONAL',
    parts_enabled: false,
    photo_rules: { ANTES: 'REQUIRED', PROBLEMA: 'OPTIONAL', DESPUES: 'HIDDEN' },
    checklist: [
      item('insp-estado', 'Estado general de la instalación', 'SELECT', ['Bueno', 'Regular', 'Malo']),
      item('insp-ventilacion', '¿Ventilación adecuada?', 'CHOICE', ['Sí', 'No']),
      item('insp-detector', '¿Cuenta con detector de fugas?', 'CHOICE', ['Sí', 'No'])
    ]
  }
];

const ensureSchema = async () => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query(`
      CREATE TABLE IF NOT EXISTS maintenance_service_types (
        id SERIAL PRIMARY KEY,
        code VARCHAR(30) NOT NULL UNIQUE,
        name VARCHAR(60) NOT NULL,
        description VARCHAR(255),
        icon VARCHAR(20) NOT NULL DEFAULT 'wrench',
        sort_order INTEGER NOT NULL DEFAULT 0,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        diagnosis_mode VARCHAR(10) NOT NULL DEFAULT 'OPTIONAL'
          CHECK (diagnosis_mode IN ('REQUIRED', 'OPTIONAL', 'HIDDEN')),
        parts_enabled BOOLEAN NOT NULL DEFAULT TRUE,
        photo_rules JSONB NOT NULL DEFAULT '{"ANTES":"REQUIRED","PROBLEMA":"OPTIONAL","DESPUES":"REQUIRED"}',
        default_labor_cost NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (default_labor_cost >= 0),
        checklist JSONB NOT NULL DEFAULT '[]',
        user_id_registration INTEGER REFERENCES users(id),
        date_time_registration TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        user_id_modification INTEGER REFERENCES users(id),
        date_time_modification TIMESTAMPTZ
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS maintenance_settings (
        id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
        problem_types JSONB NOT NULL DEFAULT '[]',
        failure_origins JSONB NOT NULL DEFAULT '[]',
        equipment_types JSONB NOT NULL DEFAULT '[]',
        parts_warehouse_id INTEGER REFERENCES warehouses(id),
        user_id_modification INTEGER REFERENCES users(id),
        date_time_modification TIMESTAMPTZ
      )
    `);
    await client.query(
      `INSERT INTO maintenance_settings (id, problem_types, failure_origins, equipment_types)
       VALUES (1, $1, $2, $3) ON CONFLICT (id) DO NOTHING`,
      [
        JSON.stringify(DEFAULT_SETTINGS.problem_types),
        JSON.stringify(DEFAULT_SETTINGS.failure_origins),
        JSON.stringify(DEFAULT_SETTINGS.equipment_types)
      ]
    );

    // Los tipos por defecto solo se siembran la primera vez (si el GERENTE borra uno, no reaparece).
    const { rows: typeCount } = await client.query('SELECT COUNT(*)::int AS total FROM maintenance_service_types');
    if (typeCount[0].total === 0) {
      for (const type of DEFAULT_TYPES) {
        await client.query(
          `INSERT INTO maintenance_service_types
             (code, name, description, icon, sort_order, diagnosis_mode, parts_enabled, photo_rules, checklist)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (code) DO NOTHING`,
          [
            type.code, type.name, type.description, type.icon, type.sort_order, type.diagnosis_mode,
            type.parts_enabled, JSON.stringify(type.photo_rules), JSON.stringify(type.checklist)
          ]
        );
      }
    }

    await client.query(`
      CREATE TABLE IF NOT EXISTS customer_equipment (
        id SERIAL PRIMARY KEY,
        customer_id INTEGER NOT NULL REFERENCES customers(id),
        equipment_type VARCHAR(60) NOT NULL,
        description VARCHAR(120),
        status VARCHAR(15) NOT NULL DEFAULT 'OPERATIVO'
          CHECK (status IN ('OPERATIVO', 'FUERA_DE_USO')),
        out_of_service_at TIMESTAMPTZ,
        last_service_id INTEGER,
        last_service_at TIMESTAMPTZ,
        user_id_registration INTEGER REFERENCES users(id),
        date_time_registration TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        date_time_modification TIMESTAMPTZ
      )
    `);
    await client.query('CREATE INDEX IF NOT EXISTS idx_customer_equipment_customer ON customer_equipment (customer_id)');

    // Columnas nuevas del servicio realizado
    const serviceColumns = [
      'service_type_id INTEGER REFERENCES maintenance_service_types(id)',
      'equipment_id INTEGER REFERENCES customer_equipment(id)',
      'equipment_label VARCHAR(190)',
      'problem_type VARCHAR(80)',
      'severity VARCHAR(15)',
      'failure_origin VARCHAR(80)',
      "checklist_answers JSONB NOT NULL DEFAULT '[]'",
      'customer_informed BOOLEAN',
      'equipment_out_of_service BOOLEAN',
      'conformity_name VARCHAR(120)',
      'conformity_dni VARCHAR(15)',
      'customer_conformity BOOLEAN',
      'follow_up_reason VARCHAR(255)',
      'follow_up_pending_work TEXT',
      'follow_up_status VARCHAR(15)',
      'follow_up_resolved_at TIMESTAMPTZ',
      'follow_up_resolved_by INTEGER REFERENCES users(id)',
      'follow_up_resolved_service_id INTEGER',
      'follow_up_resolution_notes VARCHAR(255)'
    ];
    for (const column of serviceColumns) {
      await client.query(`ALTER TABLE maintenance_services ADD COLUMN IF NOT EXISTS ${column}`);
    }
    await client.query('CREATE INDEX IF NOT EXISTS idx_maintenance_services_type_id ON maintenance_services (service_type_id)');
    await client.query('CREATE INDEX IF NOT EXISTS idx_maintenance_services_equipment ON maintenance_services (equipment_id)');
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_maintenance_services_follow_up_pending
      ON maintenance_services (next_maintenance_date) WHERE follow_up_status = 'PENDIENTE'
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS maintenance_service_parts (
        id SERIAL PRIMARY KEY,
        service_id INTEGER NOT NULL REFERENCES maintenance_services(id) ON DELETE CASCADE,
        product_id INTEGER NOT NULL REFERENCES products(id),
        product_name VARCHAR(100) NOT NULL,
        unit_name VARCHAR(40),
        quantity NUMERIC(12, 2) NOT NULL CHECK (quantity > 0),
        unit_cost NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
        unit_price NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (unit_price >= 0),
        subtotal NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (subtotal >= 0),
        warehouse_id INTEGER REFERENCES warehouses(id),
        inventory_movement_id INTEGER REFERENCES inventory_movements(id),
        date_time_registration TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query('CREATE INDEX IF NOT EXISTS idx_maintenance_service_parts_service ON maintenance_service_parts (service_id)');
    await client.query('CREATE INDEX IF NOT EXISTS idx_maintenance_service_parts_product ON maintenance_service_parts (product_id)');

    // Vínculo del movimiento de inventario con el servicio (como purchase_id para compras)
    await client.query('ALTER TABLE inventory_movements ADD COLUMN IF NOT EXISTS maintenance_service_id INTEGER');

    // Servicios anteriores: enlazar su tipo por código y abrir los seguimientos que ya pedían visita.
    await client.query(`
      UPDATE maintenance_services ms
      SET service_type_id = mst.id
      FROM maintenance_service_types mst
      WHERE ms.service_type_id IS NULL AND UPPER(ms.service_type) = mst.code
    `);
    await client.query(`
      UPDATE maintenance_services
      SET follow_up_status = 'PENDIENTE'
      WHERE follow_up_required = TRUE AND follow_up_status IS NULL AND completion_datetime IS NOT NULL
    `);

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

module.exports = {
  ensureSchema,
  CHECKLIST_ITEM_TYPES,
  FIELD_MODES,
  PHOTO_SLOTS,
  SEVERITIES,
  RESULTS,
  TYPE_ICONS,
  DEFAULT_SETTINGS
};
