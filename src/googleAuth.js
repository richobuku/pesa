/**
 * Shared Google OAuth2 helper (`src/googleAuth.js`) for Google Calendar & Gmail.
 *
 * Consumer `@gmail.com` accounts require OAuth2 (client ID + client secret + refresh token)
 * to read/send Gmail messages and send Google Calendar invites to external attendees.
 *
 * Supported env vars:
 * - GOOGLE_CLIENT_ID
 * - GOOGLE_CLIENT_SECRET
 * - GOOGLE_REFRESH_TOKEN
 * - GOOGLE_REDIRECT_URI (optional, defaults to http://localhost:3333/oauth2callback)
 */

import { google } from 'googleapis';

export const GOOGLE_OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/calendar',
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/gmail.send',
];

export const DEFAULT_REDIRECT_URI = 'http://localhost:3333/oauth2callback';

export function getGoogleOAuthConfig(env = process.env) {
  const clientId = (env.GOOGLE_CLIENT_ID || '').trim();
  const clientSecret = (env.GOOGLE_CLIENT_SECRET || '').trim();
  const refreshToken = (env.GOOGLE_REFRESH_TOKEN || '').trim();
  const redirectUri = (env.GOOGLE_REDIRECT_URI || DEFAULT_REDIRECT_URI).trim();
  return { clientId, clientSecret, refreshToken, redirectUri };
}

export function isGoogleOAuthConfigured(env = process.env) {
  const { clientId, clientSecret, refreshToken } = getGoogleOAuthConfig(env);
  return Boolean(clientId && clientSecret && refreshToken);
}

/**
 * Build an authenticated OAuth2 client using the saved refresh token.
 * Automatically refreshes access tokens in the background via `googleapis`.
 */
export function createGoogleOAuthClient(env = process.env) {
  const { clientId, clientSecret, refreshToken, redirectUri } = getGoogleOAuthConfig(env);
  if (!clientId || !clientSecret || !refreshToken) {
    return null;
  }

  const oauth2Client = new google.auth.OAuth2(clientId, clientSecret, redirectUri);
  oauth2Client.setCredentials({ refresh_token: refreshToken });
  return oauth2Client;
}
