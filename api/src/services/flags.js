import { ApiError } from '../middleware/errors.js';
import { decodeCursor, page } from '../lib/cursor.js';

// Review flags for the two admin dashboards (docs/backend-design.md §3.4, §3.5;
// docs/roles-and-auth.md "Who sees what"):
//   ZRA-Admin     reads every flag; resolves the flags assigned to zra_admin.
//   Zamtel-Admin  reads and resolves the flags assigned to zamtel_admin (payment flags).
// A flag starts a review; resolving it records the outcome. It doesn't move
// money or change the invoice or financing: those follow their own reviewed steps.

const DEFAULT_LIMIT = 20;

export function createFlagService({ db, repo, audit }) {
  /** The assigned_role a user may see, or null for every flag. */
  function scope(user) {
    if (user.role === 'zra_admin') return null;
    if (user.role === 'zamtel_admin') return 'zamtel_admin';
    throw new ApiError(403, 'FORBIDDEN', 'You do not have access to this');
  }

  function visible(user, row) {
    const only = scope(user);
    return row && (only === null || row.assigned_role === only);
  }

  const api = {
    /** GET /flags */
    async list(user, { assigned_role = null, status = null, rule_code = null, mark_id = null, limit = DEFAULT_LIMIT, cursor = null }) {
      const only = scope(user);
      if (only && assigned_role && assigned_role !== only) {
        throw new ApiError(403, 'FORBIDDEN', 'You can only see flags assigned to your role');
      }
      const after = cursor ? decodeCursor(cursor) : null;
      const rows = await repo.list({
        assignedRole: only ?? assigned_role, status, ruleCode: rule_code, markId: mark_id, limit, after,
      });
      return page(rows, limit, toFlag);
    },

    /** GET /flags/{id}. A flag outside the user's role is reported as not found. */
    async get(user, id) {
      const row = await repo.find(id);
      if (!visible(user, row)) throw new ApiError(404, 'NOT_FOUND', 'No such flag');
      return toFlag(row);
    },

    /** POST /flags/{id}/outcome: { outcome, notes? }. Only the role the flag is assigned to. */
    async resolve(user, id, { outcome, notes = null }, requestId) {
      await db.withTransaction(async (client) => {
        const flag = await repo.lock(client, id);
        if (!visible(user, flag)) throw new ApiError(404, 'NOT_FOUND', 'No such flag');
        if (flag.assigned_role !== user.role) {
          throw new ApiError(403, 'FORBIDDEN', `This flag is assigned to the ${label(flag.assigned_role)}`);
        }
        if (flag.status !== 'open') throw new ApiError(409, 'FLAG_ALREADY_RESOLVED', 'This flag is already resolved');

        await repo.resolve(client, id, { outcome, notes, resolvedBy: user.id });
        await audit.write(client, {
          event_type: 'flag_resolved', mark_id: flag.mark_id, actor: user.id, request_id: requestId,
          payload: {
            flag_id: id, rule_code: flag.rule_code, assigned_role: flag.assigned_role,
            invoice_id: flag.invoice_id, financing_id: flag.financing_id, outcome, notes,
          },
        });
      });
      return api.get(user, id);
    },
  };
  return api;
}

const label = (role) => (role === 'zra_admin' ? 'ZRA-Admin' : 'Zamtel-Admin');

function toFlag(row) {
  return {
    id: row.id,
    rule_code: row.rule_code,
    status: row.status,
    assigned_role: row.assigned_role,
    mark_id: row.mark_id,
    invoice_id: row.invoice_id,
    financing_id: row.financing_id,
    invoice_number: row.invoice_number ?? null,
    supplier: row.supplier_tpin ? { tpin: row.supplier_tpin, name: row.supplier_name } : null,
    details: row.details,
    outcome: row.outcome,
    notes: row.notes,
    resolved_by: row.resolved_by,
    resolved_at: row.resolved_at ? new Date(row.resolved_at).toISOString() : null,
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
  };
}
