import { ApiError } from '../middleware/errors.js';
import { decodeCursor, page } from '../lib/cursor.js';

// The ZRA-Admin's TPIN and compliance screen (docs/backend-design.md §3.5,
// TD-06): list businesses with what the VSDC says now, and set a business's
// TPIN or compliance status with a reason. A non-compliant supplier, or one
// whose TPIN is rejected, can't request new financing; Module 3 asks
// assertCanRequestFinancing().

const DEFAULT_LIMIT = 20;

export function createZraAdminService({ db, repo, audit, vsdc }) {
  /** What the VSDC says about one TPIN now. Never throws: an outage is shown, not hidden. */
  async function vsdcCompliance(tpin) {
    if (!vsdc) return { checked: false, reason: 'VSDC_UNAVAILABLE' };
    const result = await vsdc.getTaxpayerCompliance(tpin);
    if (result.ok) return { checked: true, compliant: result.data.compliant, simulated: result.source.simulation };
    return { checked: false, reason: result.error.code === 'TAXPAYER_NOT_FOUND' ? 'TAXPAYER_NOT_FOUND' : 'VSDC_UNAVAILABLE' };
  }

  async function withVsdc(row) {
    const live = await vsdcCompliance(row.tpin);
    return {
      ...toBusiness(row),
      vsdc: live,
      // The stored status and ZRA disagree: the admin should look at this one.
      needs_review: row.tpin_status === 'pending_review'
        || (live.checked && live.compliant !== (row.compliance_status === 'compliant')),
    };
  }

  const api = {
    /** GET /admin/zra/businesses */
    async list({ tpin_status = null, compliance_status = null, limit = DEFAULT_LIMIT, cursor = null }) {
      const after = cursor ? decodeCursor(cursor) : null;
      const rows = await repo.list({ tpinStatus: tpin_status, complianceStatus: compliance_status, limit, after });
      const { items, next_cursor } = page(rows, limit, (row) => row);
      return { items: await Promise.all(items.map(withVsdc)), next_cursor };
    },

    /** GET /admin/zra/businesses/{id} */
    async get(id) {
      const row = await repo.find(id);
      if (!row) throw new ApiError(404, 'NOT_FOUND', 'No such business');
      return withVsdc(row);
    },

    /** PATCH /admin/zra/businesses/{id}: { tpin_status?, compliance_status?, reason } */
    async update(user, id, { tpin_status, compliance_status, reason }, requestId) {
      await db.withTransaction(async (client) => {
        const before = await repo.lock(client, id);
        if (!before) throw new ApiError(404, 'NOT_FOUND', 'No such business');
        const after = {
          tpinStatus: tpin_status ?? before.tpin_status,
          complianceStatus: compliance_status ?? before.compliance_status,
        };
        if (after.tpinStatus === before.tpin_status && after.complianceStatus === before.compliance_status) {
          throw new ApiError(409, 'NO_CHANGE', 'The business already has this status');
        }
        await repo.setStatus(client, id, after);
        await audit.write(client, {
          event_type: 'business_status_changed', actor: user.id, request_id: requestId,
          payload: {
            business_id: id, tpin: before.tpin, reason,
            tpin_status: { from: before.tpin_status, to: after.tpinStatus },
            compliance_status: { from: before.compliance_status, to: after.complianceStatus },
          },
        });
      });
      return api.get(id);
    },

    /**
     * For Module 3 (Ephraim's quote and financing request). Throws 422 when the
     * ZRA-Admin has blocked the supplier from new financing:
     *   SUPPLIER_NOT_COMPLIANT  marked non-compliant (TD-06; 003 refuses it too)
     *   TPIN_REJECTED           TPIN rejected (George, 2026-12-04: blocks new financing only,
     *                           like non-compliance; invoices can still be added)
     */
    async assertCanRequestFinancing(supplierBusinessId) {
      const row = supplierBusinessId && (await repo.compliance(supplierBusinessId));
      if (!row) throw new ApiError(403, 'FORBIDDEN', 'Finish sign-up and link your business first');
      if (row.tpin_status === 'rejected') {
        throw new ApiError(422, 'TPIN_REJECTED', 'ZRA has rejected your business\'s TPIN, so it cannot request new financing. Contact ZRA to resolve it');
      }
      if (row.compliance_status !== 'compliant') {
        throw new ApiError(422, 'SUPPLIER_NOT_COMPLIANT', 'Your business is marked non-compliant by ZRA, so it cannot request new financing. Contact ZRA to resolve it');
      }
    },
  };
  return api;
}

function toBusiness(r) {
  return {
    id: r.id,
    tpin: r.tpin,
    name: r.name,
    tpin_status: r.tpin_status,
    compliance_status: r.compliance_status,
    roles: r.roles ?? [],
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}
