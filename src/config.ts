/**
 * Plain CJ sign-up link, shown only where a user needs a CJ account to use the Actor.
 * No affiliate token: Apify Store Publishing Terms 2.2.4.2(i) forbid promoting outside products or services.
 */
export const CJ_REGISTER_URL = 'https://www.cjdropshipping.com/register.html';

/** Apify Store page (with Apify affiliate code) and GitHub repo, shown in the report footer. */
export const PROMO_URL = process.env.PROMO_URL ?? 'https://apify.com/b.bouhacina/cj-dropshipping-supplier-watch?fpr=i6ouv';
export const REPO_URL = process.env.REPO_URL ?? 'https://github.com/Weapower/cj-dropshipping-supplier-watch';
export const ACTOR_NAME = 'CJ Dropshipping Supplier Watch';

/** Pay-per-event event charged once per product checked (watch) or found (find). */
export const CHARGE_EVENT = 'product-processed';

export const STATE_STORE_NAME = 'cj-dropshipping-supplier-watch-state';
export const CJ_API_BASE = process.env.CJ_API_BASE ?? 'https://developers.cjdropshipping.com/api2.0/v1';
