/**
 * What this site sells. Checkout writes the sku into the session's metadata, and the webhook reads it back:
 * the Stripe account is shared with other products and Stripe sends every endpoint every purchase, so a session
 * that does not carry this sku is someone else's and must not be recorded here.
 */
export const SKU = { jobPosting: "job_posting" } as const;

export const isJobPostingSession = (session: { metadata?: Record<string, string> | null }): boolean => session.metadata?.sku === SKU.jobPosting;
