/**
 * One-time local Google OAuth2 setup script (`npm run auth-google`).
 *
 * Generates a long-lived `GOOGLE_REFRESH_TOKEN` for Google Calendar & Gmail.
 *
 * Prerequisites:
 * 1. In Google Cloud Console (project 704910949704), enable:
 *    - Google Calendar API
 *    - Gmail API
 * 2. Configure OAuth consent screen (External -> add your Gmail as a Test User).
 * 3. Create an OAuth 2.0 Client ID (type: "Web application" or "Desktop app")
 *    and add `http://localhost:3333/oauth2callback` as an Authorized Redirect URI.
 * 4. Put `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.env` and run:
 *    `npm run auth-google`
 */

import http from 'http';
import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { google } from 'googleapis';
import { GOOGLE_OAUTH_SCOPES, DEFAULT_REDIRECT_URI } from '../src/googleAuth.js';

dotenv.config();

const clientId = (process.env.GOOGLE_CLIENT_ID || '').trim();
const clientSecret = (process.env.GOOGLE_CLIENT_SECRET || '').trim();
const redirectUri = (process.env.GOOGLE_REDIRECT_URI || DEFAULT_REDIRECT_URI).trim();

if (!clientId || !clientSecret) {
  console.error('❌ Missing GOOGLE_CLIENT_ID or GOOGLE_CLIENT_SECRET in .env');
  console.error('\nAdd these two lines to your .env file first:');
  console.error('  GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com');
  console.error('  GOOGLE_CLIENT_SECRET=your-client-secret');
  console.error('\nThen run: npm run auth-google');
  process.exit(1);
}

const oauth2Client = new google.auth.OAuth2(clientId, clientSecret, redirectUri);

const authUrl = oauth2Client.generateAuthUrl({
  access_type: 'offline',
  prompt: 'consent', // Forces Google to return a refresh_token
  scope: GOOGLE_OAUTH_SCOPES,
});

const parsedRedirect = new URL(redirectUri);
const listenPort = Number(parsedRedirect.port || 3333);

const server = http.createServer(async (req, res) => {
  try {
    const reqUrl = new URL(req.url, `http://localhost:${listenPort}`);
    if (reqUrl.pathname !== parsedRedirect.pathname) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }

    const code = reqUrl.searchParams.get('code');
    const errParam = reqUrl.searchParams.get('error');
    if (errParam) {
      res.writeHead(400, { 'Content-Type': 'text/html' });
      res.end(`<h2>Authorization failed: ${errParam}</h2><p>You can close this tab.</p>`);
      server.close();
      process.exit(1);
    }

    if (!code) {
      res.writeHead(400);
      res.end('Missing code parameter');
      return;
    }

    const { tokens } = await oauth2Client.getToken(code);
    if (!tokens.refresh_token) {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<h2>Connected, but no refresh token returned.</h2><p>Revoke app access at myaccount.google.com/permissions and re-run.</p>');
      console.error('⚠️  No refresh_token returned. Revoke prior access at https://myaccount.google.com/permissions and re-run.');
      server.close();
      process.exit(1);
    }

    // Update local .env if present
    const envPath = path.resolve(process.cwd(), '.env');
    if (fs.existsSync(envPath)) {
      let content = fs.readFileSync(envPath, 'utf8');
      if (/^GOOGLE_REFRESH_TOKEN=.*/m.test(content)) {
        content = content.replace(/^GOOGLE_REFRESH_TOKEN=.*/m, `GOOGLE_REFRESH_TOKEN=${tokens.refresh_token}`);
      } else {
        content = `${content.trimEnd()}\nGOOGLE_REFRESH_TOKEN=${tokens.refresh_token}\n`;
      }
      fs.writeFileSync(envPath, content, 'utf8');
    }

    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<h2>✅ Pesa is now connected to your Google Calendar & Gmail!</h2><p>You can close this tab and return to your terminal.</p>');

    console.log('\n✅ Success! Saved GOOGLE_REFRESH_TOKEN to .env.\n');
    console.log('Add these 3 environment variables to Render (pesa-secrets / Environment):');
    console.log(`GOOGLE_CLIENT_ID=${clientId}`);
    console.log(`GOOGLE_CLIENT_SECRET=${clientSecret}`);
    console.log(`GOOGLE_REFRESH_TOKEN=${tokens.refresh_token}\n`);

    server.close();
    process.exit(0);
  } catch (err) {
    console.error('❌ OAuth callback error:', err);
    res.writeHead(500);
    res.end(`Error: ${err.message}`);
    server.close();
    process.exit(1);
  }
});

server.listen(listenPort, () => {
  console.log('\n🔐 Pesa Google Calendar & Gmail Authorization\n');
  console.log('1. Open this URL in your browser and sign in with your Gmail account:\n');
  console.log(`   ${authUrl}\n`);
  console.log(`2. Waiting for callback on ${redirectUri} ...\n`);
});
