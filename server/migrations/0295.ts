export default {
    version: 295,
    description: 'insurance: insurance_policies table; reminder origin insurance_expiry',
    // FR-02: the independent insurance module keeps its policies in its own
    // table. All fields except the name are optional. `document_id` links an
    // optional attachment to family_documents (deleting the document leaves
    // the policy in place with document_id NULL).
    //
    // `insurance_expiry` joins the CHECK list of reminders.entity_type.
    // SQLite cannot widen a column CHECK in place, so the table is rebuilt
    // the same way as v294 did (foreign keys off: notification_deliveries
    // references reminders with ON DELETE CASCADE and would go with the DROP).
    // The CHECK repeats every origin v294 knew, plus the new one; indexes and
    // the four triggers are recreated verbatim.
    foreignKeysOff: true,
    up: `
      CREATE TABLE insurance_policies (
        id                    INTEGER PRIMARY KEY AUTOINCREMENT,
        name                  TEXT    NOT NULL,
        policy_number         TEXT,
        insurer               TEXT,
        policy_type           TEXT,
        holder_name           TEXT,
        insured_name          TEXT,
        coverage_amount       REAL,
        premium               REAL,
        payment_frequency     TEXT,
        start_date            TEXT,
        end_date              TEXT,
        renewal_reminder_days INTEGER DEFAULT 30 CHECK(renewal_reminder_days IS NULL OR (renewal_reminder_days BETWEEN 0 AND 365)),
        note                  TEXT,
        document_id           INTEGER REFERENCES family_documents(id) ON DELETE SET NULL,
        visibility            TEXT    NOT NULL DEFAULT 'family' CHECK(visibility IN ('private', 'family')),
        created_by            INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at            TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        updated_at            TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );
      CREATE INDEX idx_insurance_policies_end_date ON insurance_policies(end_date);
      CREATE INDEX idx_insurance_policies_created_by ON insurance_policies(created_by);

      DROP TRIGGER IF EXISTS trg_reminders_tasks_ad;
      DROP TRIGGER IF EXISTS trg_reminders_events_ad;
      DROP TRIGGER IF EXISTS trg_reminders_shopping_move_notices_ad;
      DROP TRIGGER IF EXISTS trg_reminders_tasks_due_cleared;
      CREATE TABLE reminders_new (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        entity_type TEXT    NOT NULL CHECK(entity_type IN ('task', 'event', 'subscription', 'inventory_item', 'inventory_tracked_date', 'pantry_item', 'cycle_period', 'cycle_log_nudge', 'schedule_entry', 'schedule_extra_entry', 'waste_pickup', 'document_expiry', 'health_prevention_due', 'fasting_goal', 'fasting_next_start', 'shopping_move_returned', 'medication_expiry', 'insurance_expiry')),
        entity_id   INTEGER NOT NULL,
        remind_at   TEXT    NOT NULL,
        dismissed   INTEGER NOT NULL DEFAULT 0,
        created_by  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        pushed_at   TEXT,
        assigned_from INTEGER REFERENCES users(id) ON DELETE SET NULL
      );
      INSERT INTO reminders_new (id, entity_type, entity_id, remind_at, dismissed, created_by, created_at, pushed_at, assigned_from)
        SELECT id, entity_type, entity_id, remind_at, dismissed, created_by, created_at, pushed_at, assigned_from FROM reminders;
      DROP TABLE reminders;
      ALTER TABLE reminders_new RENAME TO reminders;
      CREATE INDEX idx_reminders_entity ON reminders(entity_type, entity_id);
      CREATE INDEX idx_reminders_remind ON reminders(remind_at);
      CREATE INDEX idx_reminders_user ON reminders(created_by);
      CREATE INDEX idx_reminders_assigned_from ON reminders(assigned_from);

      CREATE TRIGGER trg_reminders_tasks_ad
      AFTER DELETE ON tasks BEGIN
        DELETE FROM reminders WHERE entity_type = 'task' AND entity_id = OLD.id;
      END;
      CREATE TRIGGER trg_reminders_events_ad
      AFTER DELETE ON calendar_events BEGIN
        DELETE FROM reminders WHERE entity_type = 'event' AND entity_id = OLD.id;
      END;
      CREATE TRIGGER trg_reminders_shopping_move_notices_ad
      AFTER DELETE ON shopping_move_notices BEGIN
        DELETE FROM reminders WHERE entity_type = 'shopping_move_returned' AND entity_id = OLD.id;
      END;
      CREATE TRIGGER trg_reminders_tasks_due_cleared
      AFTER UPDATE OF due_date ON tasks
      WHEN OLD.due_date IS NOT NULL AND NEW.due_date IS NULL
      BEGIN
        DELETE FROM reminders WHERE entity_type = 'task' AND entity_id = NEW.id;
      END;
    `,
  };
