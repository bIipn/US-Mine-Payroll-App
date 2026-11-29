/**
 * The MineMuster server. A publishable key is meant to be in client code: row
 * level security on the server is what keeps one company's records from
 * another's. A build can point at another project with the two VITE_ settings.
 */
export const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || 'https://jtdidkczekkzompmjfng.supabase.co';
export const SUPABASE_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_njFgKrjUfyvc89_4SROxxw_VjWsZjiE';

/**
 * Billing, on Stripe. These are public addresses, made to be opened by anyone:
 * the payment link that starts the 14-day trial (it takes a card, and Stripe
 * charges it when the trial ends), and the page where a customer signs in to
 * Stripe's billing portal. Opening either is a navigation away from the
 * dashboard, never a call it makes, so the page's connect-src stays as it is.
 * After checkout, Stripe sends the person back to /billing?started=<session>.
 */
export const TRIAL_LINK = 'https://buy.stripe.com/7sYcN54pO7BpbiE7BPcEw00';
export const BILLING_PORTAL = 'https://billing.stripe.com/p/login/7sYcN54pO7BpbiE7BPcEw00';

/**
 * A company has one free trial: the server counts no second one
 * (company_billing). One that has had it starts again on this payment link
 * instead, for the same $300 monthly price with no trial, so the card is
 * charged at checkout. Its metadata, and its subscriptions', is app=minemuster,
 * as on the trial link. Left empty, the Billing page tells such a company to
 * write to us instead of offering a checkout, so nobody is sent to a trial
 * that will not open the dashboard.
 */
export const RESTART_LINK = 'https://buy.stripe.com/28E3cv8G4cVJ4Ug3lzcEw01';

/** Where people write to MineMuster: the contact form on the website. */
export const CONTACT_PAGE = 'https://minemuster.com/contact';

/** The crew app's page in the App Store. */
export const APP_STORE = 'https://apps.apple.com/us/app/minemuster/id6838009130';

/**
 * Where the crew get the app: the iPhone app is in the App Store, and the
 * Android app is not in Google Play yet, so Android phones are set up with
 * the company. Said wherever the dashboard sends a supervisor to put the crew
 * on.
 */
export const CREW_APP = 'On iPhone, the crew get MineMuster from the App Store. The Android app is coming to Google Play: until it is there, write to us at minemuster.com/contact and we set up Android phones with you.';
