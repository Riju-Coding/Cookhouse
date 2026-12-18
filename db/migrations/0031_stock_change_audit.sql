-- ============================================================================
-- INhouseFM Migration 0031: Stock change audit (ENG-0022)
-- Every insert, edit and delete of an opening stock, purchase, consumption or
-- issue row is written to an append-only change log by database triggers, so a
-- change is recorded even when it does not come through the app.
--
-- The app tells the trigger who made the change and why through transaction
-- settings (app.stock_actor_*, app.stock_change_*). A change with no settings
-- is recorded as made outside the app.
--
-- Back-dated changes are flagged for review:
--   * an edit or delete of an entry dated before today (IST), or
--   * a new entry dated more than one day back,
-- unless the person holds stock.change:approve (trusted) or the change was
-- applied from an approved change request.
--
-- Changes to dates older than yesterday by people without stock.change:approve
-- are not applied directly: the app files a change request instead, kept in
-- erp_supply.stock_change_requests until an approver approves or rejects it.
-- ============================================================================

BEGIN;

CREATE TABLE erp_supply.stock_entry_changes (
    id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    entry_kind        TEXT NOT NULL CHECK (entry_kind IN ('opening', 'purchase', 'consumption', 'issue')),
    entry_id          TEXT NOT NULL,
    action            TEXT NOT NULL CHECK (action IN ('INSERT', 'UPDATE', 'DELETE')),
    entry_date        DATE,
    old_entry_date    DATE,
    ingredient_id     TEXT,
    ingredient_name   TEXT,
    before_data       JSONB,
    after_data        JSONB,
    changed_fields    TEXT[] NOT NULL DEFAULT '{}',
    qty_before        NUMERIC(16,4),
    qty_after         NUMERIC(16,4),
    changed_by        TEXT,
    changed_by_label  TEXT,
    reason            TEXT,
    source            TEXT NOT NULL DEFAULT 'outside_app'
                      CHECK (source IN ('screen', 'import', 'approval', 'outside_app')),
    backdated         BOOLEAN NOT NULL DEFAULT false,
    change_request_id UUID,
    changed_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    review_status     TEXT NOT NULL DEFAULT 'NOT_NEEDED'
                      CHECK (review_status IN ('NOT_NEEDED', 'PENDING', 'REVIEWED')),
    reviewed_by       TEXT,
    reviewed_at       TIMESTAMPTZ,
    review_note       TEXT
);

CREATE INDEX idx_stock_entry_changes_entry ON erp_supply.stock_entry_changes (entry_kind, entry_id, changed_at);
CREATE INDEX idx_stock_entry_changes_ing_date ON erp_supply.stock_entry_changes (ingredient_id, entry_date);
CREATE INDEX idx_stock_entry_changes_pending ON erp_supply.stock_entry_changes (changed_at)
    WHERE review_status = 'PENDING';

CREATE SEQUENCE erp_supply.stock_change_request_seq;

CREATE TABLE erp_supply.stock_change_requests (
    id                    UUID PRIMARY KEY,
    request_no            TEXT NOT NULL UNIQUE,
    status                TEXT NOT NULL DEFAULT 'PENDING'
                          CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'FAILED')),
    requested_by          TEXT NOT NULL,
    requested_by_label    TEXT NOT NULL,
    requested_by_email    TEXT,
    reason                TEXT NOT NULL,
    operations            JSONB NOT NULL,
    summary               TEXT NOT NULL DEFAULT '',
    entry_dates           DATE[] NOT NULL DEFAULT '{}',
    decided_by            TEXT,
    decided_by_label      TEXT,
    decided_at            TIMESTAMPTZ,
    decision_note         TEXT,
    failure               TEXT,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_stock_change_requests_status ON erp_supply.stock_change_requests (status, created_at);

-- Writes one change-log row for a stock entry change. TG_ARGV[0] is the entry kind.
CREATE OR REPLACE FUNCTION erp_supply.log_stock_entry_change()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_kind       TEXT := TG_ARGV[0];
    v_old        JSONB;
    v_new        JSONB;
    v_row        JSONB;
    v_date_col   TEXT := CASE WHEN TG_ARGV[0] = 'opening' THEN 'effective_date' ELSE 'tx_date' END;
    v_qty_col    TEXT := CASE WHEN TG_ARGV[0] = 'opening' THEN 'opening_qty' ELSE 'qty' END;
    v_new_date   DATE;
    v_old_date   DATE;
    v_today      DATE;
    v_fields     TEXT[] := '{}';
    v_source     TEXT := NULLIF(current_setting('app.stock_change_source', true), '');
    v_trusted    BOOLEAN := COALESCE(NULLIF(current_setting('app.stock_trusted', true), ''), 'false') = 'true';
    v_request    TEXT := NULLIF(current_setting('app.stock_change_request_id', true), '');
    v_review     TEXT := 'NOT_NEEDED';
    v_backdated  BOOLEAN := false;
BEGIN
    IF TG_OP IN ('UPDATE', 'DELETE') THEN
        v_old := to_jsonb(OLD) - 'updated_at' - 'created_at';
    END IF;
    IF TG_OP IN ('INSERT', 'UPDATE') THEN
        v_new := to_jsonb(NEW) - 'updated_at' - 'created_at';
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF v_old = v_new THEN
            RETURN NULL; -- nothing changed: no log row
        END IF;
        SELECT COALESCE(array_agg(k ORDER BY k), '{}') INTO v_fields
        FROM (
            SELECT key AS k FROM jsonb_each(v_new)
            WHERE v_old -> key IS DISTINCT FROM v_new -> key
        ) d;
    END IF;

    v_row := COALESCE(v_new, v_old);
    v_new_date := NULLIF(v_row ->> v_date_col, '')::date;
    IF v_old IS NOT NULL THEN
        v_old_date := NULLIF(v_old ->> v_date_col, '')::date;
    END IF;

    v_today := COALESCE(
        NULLIF(current_setting('app.stock_today', true), '')::date,
        (now() AT TIME ZONE 'Asia/Kolkata')::date
    );

    v_backdated := (v_new_date IS NOT NULL AND v_new_date < v_today)
                OR (v_old_date IS NOT NULL AND v_old_date < v_today);

    IF v_source IS NULL THEN
        v_source := 'outside_app';
    END IF;

    IF v_source <> 'approval' AND NOT v_trusted THEN
        IF TG_OP = 'INSERT' THEN
            IF v_new_date IS NOT NULL AND v_new_date < v_today - 1 THEN
                v_review := 'PENDING';
            END IF;
        ELSIF v_backdated THEN
            v_review := 'PENDING';
        END IF;
    END IF;

    INSERT INTO erp_supply.stock_entry_changes (
        entry_kind, entry_id, action, entry_date, old_entry_date, ingredient_id, ingredient_name,
        before_data, after_data, changed_fields, qty_before, qty_after,
        changed_by, changed_by_label, reason, source, backdated, change_request_id, review_status
    ) VALUES (
        v_kind,
        v_row ->> 'legacy_fs_id',
        TG_OP,
        v_new_date,
        CASE WHEN TG_OP = 'UPDATE' AND v_old_date IS DISTINCT FROM v_new_date THEN v_old_date END,
        v_row ->> 'ingredient_id',
        v_row ->> 'ingredient_name',
        v_old,
        v_new,
        v_fields,
        NULLIF(v_old ->> v_qty_col, '')::numeric,
        NULLIF(v_new ->> v_qty_col, '')::numeric,
        NULLIF(current_setting('app.stock_actor_id', true), ''),
        NULLIF(current_setting('app.stock_actor_label', true), ''),
        NULLIF(current_setting('app.stock_change_reason', true), ''),
        v_source,
        v_backdated,
        v_request::uuid,
        v_review
    );
    RETURN NULL;
END;
$$;

CREATE TRIGGER trg_stock_opening_change_log
    AFTER INSERT OR UPDATE OR DELETE ON erp_supply.legacy_stock_opening_snapshots
    FOR EACH ROW EXECUTE FUNCTION erp_supply.log_stock_entry_change('opening');

CREATE TRIGGER trg_stock_purchase_change_log
    AFTER INSERT OR UPDATE OR DELETE ON erp_supply.legacy_stock_purchases
    FOR EACH ROW EXECUTE FUNCTION erp_supply.log_stock_entry_change('purchase');

CREATE TRIGGER trg_stock_consumption_change_log
    AFTER INSERT OR UPDATE OR DELETE ON erp_supply.legacy_stock_consumptions
    FOR EACH ROW EXECUTE FUNCTION erp_supply.log_stock_entry_change('consumption');

CREATE TRIGGER trg_stock_issue_change_log
    AFTER INSERT OR UPDATE OR DELETE ON erp_supply.legacy_stock_issues
    FOR EACH ROW EXECUTE FUNCTION erp_supply.log_stock_entry_change('issue');

-- The change log is append-only: rows cannot be deleted, and only the review
-- columns of a row can be changed.
CREATE OR REPLACE FUNCTION erp_supply.guard_stock_entry_changes()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_review_cols TEXT[] := ARRAY['review_status', 'reviewed_by', 'reviewed_at', 'review_note'];
BEGIN
    IF TG_OP = 'DELETE' OR TG_OP = 'TRUNCATE' THEN
        RAISE EXCEPTION 'The stock change log cannot be deleted';
    END IF;
    IF (to_jsonb(OLD) - v_review_cols) IS DISTINCT FROM (to_jsonb(NEW) - v_review_cols) THEN
        RAISE EXCEPTION 'Only the review of a stock change can be updated';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_stock_entry_changes_guard
    BEFORE UPDATE OR DELETE ON erp_supply.stock_entry_changes
    FOR EACH ROW EXECUTE FUNCTION erp_supply.guard_stock_entry_changes();

CREATE TRIGGER trg_stock_entry_changes_no_truncate
    BEFORE TRUNCATE ON erp_supply.stock_entry_changes
    FOR EACH STATEMENT EXECUTE FUNCTION erp_supply.guard_stock_entry_changes();

ALTER TABLE erp_supply.stock_entry_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_supply.stock_change_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON erp_supply.stock_entry_changes, erp_supply.stock_change_requests FROM PUBLIC;
REVOKE ALL ON SEQUENCE erp_supply.stock_change_request_seq FROM PUBLIC;

INSERT INTO core_iam.permissions (key, domain, description, sensitivity) VALUES
    ('stock.change:approve', 'stock', 'Approve back-dated stock changes and review the stock change log', 'CONFIDENTIAL')
ON CONFLICT (key) DO NOTHING;

COMMIT;
