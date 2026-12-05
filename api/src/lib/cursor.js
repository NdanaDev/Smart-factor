import { ApiError } from '../middleware/errors.js';

// List cursors (backend-design §2, "Lists"): opaque to the app, they carry
// the last row's created_at (UTC, microseconds) and id. Repositories select
// that pair as `cursor_key` and page with (created_at, id) < cursor.

export function encodeCursor(cursorKey) {
  return Buffer.from(cursorKey).toString('base64url');
}

/** @returns {[string, string]} [created_at, id] */
export function decodeCursor(cursor) {
  const [at, id] = Buffer.from(cursor, 'base64url').toString().split('|');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}$/.test(at ?? '') || !/^[0-9a-f-]{36}$/.test(id ?? '')) {
    throw new ApiError(400, 'VALIDATION_FAILED', 'The cursor is not valid. Start from the first page');
  }
  return [at, id];
}

/** Repositories fetch limit + 1 rows; this cuts the page and makes the next cursor. */
export function page(rows, limit, toItem) {
  const items = rows.slice(0, limit);
  return {
    items: items.map(toItem),
    next_cursor: rows.length > limit ? encodeCursor(items.at(-1).cursor_key) : null,
  };
}
