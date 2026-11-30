/**
 * The shape check for the company's records lives in `src/domain/recordShape.ts`, where the phones
 * and the server's `record_problem` are held to the same rules. The dashboard reads leniently, as it
 * always has; this file is only where its pages import it from.
 */
export { CATEGORIES, isArr, isNum, isObj, isStr, problemWith } from '@app/domain/recordShape';
