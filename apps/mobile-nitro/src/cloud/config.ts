// Nitro has not migrated its native account sheet to DoeDesk Cloud. Direct pairing is available.
export const CLERK_PUBLISHABLE_KEY = "";
export const CLERK_RELAY_JWT_TEMPLATE = "";
export const RELAY_URL = "https://relay.doedesk.com";
export const CONNECT_AVAILABLE = Boolean(CLERK_PUBLISHABLE_KEY && CLERK_RELAY_JWT_TEMPLATE);
