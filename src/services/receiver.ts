import { CAN_SEND } from '../config';
import type * as Merge from '../domain/merge';

/**
 * What a phone that receives its company's records merges and trims them with:
 * the merge of a page (src/domain/merge.ts, and onTop.ts, keep.ts and
 * recordShape.ts behind it) and the trim of what the phone keeps (keep.ts).
 * The round hands them to the store (applyReceived, trimKept), which never
 * imports them.
 *
 * They are in a build only when the build names a server and is not a preview.
 * The condition below is written with the settings themselves, as connection.ts
 * loads server.ts, so the bundler reads it as a constant: in a build without
 * them it is false, the `require` is dropped before the bundle is made, and
 * none of it is in the app. (The public preview is one of those.) This is the
 * only place that loads merge.ts; src/__tests__/folded.test.ts holds it so.
 */
const loaded: typeof Merge | null =
  process.env.EXPO_PUBLIC_SUPABASE_URL && process.env.EXPO_PUBLIC_SUPABASE_KEY && process.env.EXPO_PUBLIC_DEMO === '0'
    ? require('../domain/merge')
    : null;

export interface Receiver {
  mergePage: Merge.MergePage;
  trimReceived: typeof Merge.trimReceived;
  keepFrom: typeof Merge.keepFrom;
  KEEP_BYTES: typeof Merge.KEEP_BYTES;
}

/**
 * The merge and the trim, or null in a build that has no server, is a preview or holds the sample crew: those
 * never receive (`CAN_SEND` in config.ts).
 */
export const receiver: Receiver | null =
  loaded && CAN_SEND ? { mergePage: loaded.mergePage, trimReceived: loaded.trimReceived, keepFrom: loaded.keepFrom, KEEP_BYTES: loaded.KEEP_BYTES } : null;
