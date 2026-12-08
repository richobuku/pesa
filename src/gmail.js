/**
 * Gmail client (`src/gmail.js`) for Pesa.
 *
 * Supports:
 * - Searching & listing inbox messages (`listEmails`)
 * - Reading full decoded email body & headers (`getEmail`)
 * - Creating Gmail drafts (`createDraft`)
 * - Sending emails or replying in-thread (`sendEmail`)
 */

import { google } from 'googleapis';
import { createGoogleOAuthClient, isGoogleOAuthConfigured } from './googleAuth.js';

function decodeBase64Url(data = '') {
  if (!data) return '';
  const normalized = String(data).replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(normalized, 'base64').toString('utf8');
}

function encodeBase64Url(str = '') {
  return Buffer.from(String(str), 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function stripHtml(html = '') {
  return String(html)
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function getHeader(headers = [], name) {
  const lower = String(name).toLowerCase();
  const found = headers.find((h) => String(h.name || '').toLowerCase() === lower);
  return found ? String(found.value || '') : '';
}

function extractBodyFromPayload(payload) {
  if (!payload) return '';

  // Direct body on non-multipart message
  if (payload.body?.data && (!payload.parts || payload.parts.length === 0)) {
    const text = decodeBase64Url(payload.body.data);
    return payload.mimeType === 'text/html' ? stripHtml(text) : text.trim();
  }

  // Recursive search preferring text/plain over text/html
  let plainText = '';
  let htmlText = '';
  const stack = [...(payload.parts || [])];

  while (stack.length > 0) {
    const part = stack.shift();
    if (!part) continue;
    if (part.parts && part.parts.length > 0) {
      stack.push(...part.parts);
    }
    if (part.mimeType === 'text/plain' && part.body?.data && !plainText) {
      plainText = decodeBase64Url(part.body.data).trim();
    } else if (part.mimeType === 'text/html' && part.body?.data && !htmlText) {
      htmlText = stripHtml(decodeBase64Url(part.body.data));
    }
  }

  return plainText || htmlText || '';
}

function extractAttachmentNames(payload) {
  const names = [];
  const stack = [...(payload?.parts || [])];
  while (stack.length > 0) {
    const part = stack.shift();
    if (!part) continue;
    if (part.filename) names.push(part.filename);
    if (part.parts) stack.push(...part.parts);
  }
  return names;
}

function cleanHeaderValue(val = '') {
  return String(val).replace(/[\r\n]+/g, ' ').trim();
}

export function buildRawMimeMessage({
  to,
  subject,
  body,
  cc = '',
  bcc = '',
  inReplyTo = '',
  references = '',
}) {
  const lines = [
    `To: ${cleanHeaderValue(to)}`,
    ...(cc ? [`Cc: ${cleanHeaderValue(cc)}`] : []),
    ...(bcc ? [`Bcc: ${cleanHeaderValue(bcc)}`] : []),
    `Subject: ${cleanHeaderValue(subject)}`,
    ...(inReplyTo ? [`In-Reply-To: ${cleanHeaderValue(inReplyTo)}`] : []),
    ...(references ? [`References: ${cleanHeaderValue(references)}`] : []),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    '',
    String(body || ''),
  ];
  return encodeBase64Url(lines.join('\r\n'));
}

export class GmailClient {
  constructor({ gmailApi = null, userId = 'me' } = {}) {
    this.gmailApi = gmailApi;
    this.userId = userId;
  }

  isConfigured() {
    return Boolean(this.gmailApi || isGoogleOAuthConfigured());
  }

  _ensureApi() {
    if (this.gmailApi) return this.gmailApi;
    const auth = createGoogleOAuthClient();
    if (!auth) {
      throw new Error(
        'Gmail is not connected yet. Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_REFRESH_TOKEN (run `npm run auth-google`).'
      );
    }
    this.gmailApi = google.gmail({ version: 'v1', auth });
    return this.gmailApi;
  }

  async listEmails({ query = '', maxResults = 10, unreadOnly = false } = {}) {
    const api = this._ensureApi();
    const qParts = [];
    if (unreadOnly) qParts.push('is:unread');
    if (query) qParts.push(String(query).trim());

    const listRes = await api.users.messages.list({
      userId: this.userId,
      q: qParts.join(' ') || undefined,
      maxResults: Math.min(Math.max(1, Number(maxResults) || 10), 25),
    });

    const refs = listRes.data.messages || [];
    if (refs.length === 0) return [];

    const details = await Promise.all(
      refs.map(async (ref) => {
        const msgRes = await api.users.messages.get({
          userId: this.userId,
          id: ref.id,
          format: 'metadata',
          metadataHeaders: ['From', 'To', 'Subject', 'Date'],
        });
        const m = msgRes.data;
        const headers = m.payload?.headers || [];
        return {
          id: m.id,
          threadId: m.threadId,
          from: getHeader(headers, 'From'),
          to: getHeader(headers, 'To'),
          subject: getHeader(headers, 'Subject') || '(No subject)',
          date: getHeader(headers, 'Date'),
          snippet: m.snippet || '',
          unread: Array.isArray(m.labelIds) && m.labelIds.includes('UNREAD'),
        };
      })
    );

    return details;
  }

  async getEmail(messageId) {
    if (!messageId) throw new Error('message_id is required.');
    const api = this._ensureApi();
    const msgRes = await api.users.messages.get({
      userId: this.userId,
      id: messageId,
      format: 'full',
    });
    const m = msgRes.data;
    const headers = m.payload?.headers || [];
    const rawBody = extractBodyFromPayload(m.payload);
    const body = rawBody.length > 4000 ? `${rawBody.slice(0, 4000)}\n...[truncated]` : rawBody;

    return {
      id: m.id,
      threadId: m.threadId,
      messageIdHeader: getHeader(headers, 'Message-ID'),
      referencesHeader: getHeader(headers, 'References'),
      from: getHeader(headers, 'From'),
      to: getHeader(headers, 'To'),
      cc: getHeader(headers, 'Cc'),
      subject: getHeader(headers, 'Subject') || '(No subject)',
      date: getHeader(headers, 'Date'),
      snippet: m.snippet || '',
      body,
      attachments: extractAttachmentNames(m.payload),
      unread: Array.isArray(m.labelIds) && m.labelIds.includes('UNREAD'),
    };
  }

  async _prepareReplyContext(replyToMessageId, subject) {
    if (!replyToMessageId) {
      return { threadId: undefined, inReplyTo: '', references: '', subject };
    }
    const orig = await this.getEmail(replyToMessageId);
    const finalSubject =
      subject || (orig.subject.toLowerCase().startsWith('re:') ? orig.subject : `Re: ${orig.subject}`);
    const refs = [orig.referencesHeader, orig.messageIdHeader].filter(Boolean).join(' ');
    return {
      threadId: orig.threadId,
      inReplyTo: orig.messageIdHeader,
      references: refs,
      subject: finalSubject,
      defaultTo: orig.from,
    };
  }

  async createDraft({ to, subject = '', body = '', cc = '', bcc = '', replyToMessageId = '' }) {
    const api = this._ensureApi();
    const replyCtx = await this._prepareReplyContext(replyToMessageId, subject);
    const finalTo = to || replyCtx.defaultTo;
    if (!finalTo) throw new Error('Recipient `to` email address is required.');

    const raw = buildRawMimeMessage({
      to: finalTo,
      subject: replyCtx.subject || '(No subject)',
      body,
      cc,
      bcc,
      inReplyTo: replyCtx.inReplyTo,
      references: replyCtx.references,
    });

    const res = await api.users.drafts.create({
      userId: this.userId,
      requestBody: {
        message: {
          raw,
          ...(replyCtx.threadId ? { threadId: replyCtx.threadId } : {}),
        },
      },
    });

    return {
      draftId: res.data.id,
      messageId: res.data.message?.id || '',
      threadId: res.data.message?.threadId || replyCtx.threadId || '',
      to: finalTo,
      subject: replyCtx.subject || '(No subject)',
    };
  }

  async sendEmail({ to, subject = '', body = '', cc = '', bcc = '', replyToMessageId = '' }) {
    const api = this._ensureApi();
    const replyCtx = await this._prepareReplyContext(replyToMessageId, subject);
    const finalTo = to || replyCtx.defaultTo;
    if (!finalTo) throw new Error('Recipient `to` email address is required.');

    const raw = buildRawMimeMessage({
      to: finalTo,
      subject: replyCtx.subject || '(No subject)',
      body,
      cc,
      bcc,
      inReplyTo: replyCtx.inReplyTo,
      references: replyCtx.references,
    });

    const res = await api.users.messages.send({
      userId: this.userId,
      requestBody: {
        raw,
        ...(replyCtx.threadId ? { threadId: replyCtx.threadId } : {}),
      },
    });

    return {
      sent: true,
      messageId: res.data.id,
      threadId: res.data.threadId || replyCtx.threadId || '',
      to: finalTo,
      subject: replyCtx.subject || '(No subject)',
    };
  }
}
