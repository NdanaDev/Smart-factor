// Audit chain check (docs/backend-design.md §5). Daily: re-computes the hash
// chain (004's audit_first_break). A break means someone changed or removed a
// past event; the ZRA-Admin gets one AUDIT_CHAIN_BROKEN flag (not one a day)
// pointing at the first broken event.

export function createAuditChainJob({ db, repo, flags }) {
  return {
    async run() {
      const brk = await repo.firstBreak();
      if (!brk) return { valid: true, flagged: false };
      const first_break = { event_id: Number(brk.event_id), problem: brk.problem };
      const flagged = await db.withTransaction(async (client) => {
        if (await repo.openFlag(client, 'AUDIT_CHAIN_BROKEN')) return false;
        await flags.raise(client, { rule_code: 'AUDIT_CHAIN_BROKEN', assigned_role: 'zra_admin', details: first_break });
        return true;
      });
      return { valid: false, first_break, flagged };
    },
  };
}
