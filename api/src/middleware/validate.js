import { errors } from './errors.js';

// validate({ body, query, params }) with zod schemas. Parsed values replace the
// raw ones on req.valid, so handlers only ever see checked input.
export function validate(schemas) {
  return (req, _res, next) => {
    const valid = {};
    const issues = [];
    for (const part of ['params', 'query', 'body']) {
      if (!schemas[part]) continue;
      const result = schemas[part].safeParse(req[part] ?? {});
      if (result.success) {
        valid[part] = result.data;
      } else {
        for (const issue of result.error.issues) {
          issues.push({ in: part, path: issue.path.join('.'), message: issue.message });
        }
      }
    }
    if (issues.length > 0) return next(errors.validation('Some fields are missing or not valid', issues));
    req.valid = valid;
    next();
  };
}
