/**
 * Google Calendar client (`src/calendar.js`) for Pesa.
 *
 * Supports:
 * - Listing upcoming / date-range events (`listEvents`)
 * - Creating events with attendees & optional Google Meet links (`createEvent`)
 * - Rescheduling / updating dates, times, titles, locations, or attendees (`updateEvent`)
 * - Deleting / canceling events (`deleteEvent`)
 * - Fetching a single event (`getEvent`)
 */

import crypto from 'crypto';
import { google } from 'googleapis';
import { createGoogleOAuthClient, isGoogleOAuthConfigured } from './googleAuth.js';

export const DEFAULT_CALENDAR_ID = 'primary';
export const DEFAULT_TIMEZONE = process.env.TIMEZONE || 'Africa/Kampala';
export const DEFAULT_UTC_OFFSET = '+03:00';

/**
 * Normalize an ISO datetime or date string into a Google Calendar `{ date }` or `{ dateTime, timeZone }` object.
 * - `"2026-12-10"` -> `{ date: "2026-12-10" }` (all-day)
 * - `"2026-12-10T14:00:00"` -> `{ dateTime: "2026-12-10T14:00:00+03:00", timeZone: "Africa/Kampala" }`
 * - `"2026-12-10T14:00:00+03:00"` or `"2026-12-10T11:00:00Z"` -> `{ dateTime: ..., timeZone }`
 */
export function normalizeCalendarDateTime(input, timeZone = DEFAULT_TIMEZONE, defaultOffset = DEFAULT_UTC_OFFSET) {
  if (!input) return null;
  const s = String(input).trim();

  // All-day date: YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return { date: s };
  }

  // Space-separated date & time: "2026-12-10 14:00" or "2026-12-10 14:00:00"
  let normalized = s.replace(' ', 'T');
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(normalized)) {
    normalized += ':00';
  }

  // Append default offset if no timezone designator (Z or ±HH:MM) is present
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(normalized)) {
    normalized += defaultOffset;
  }

  return { dateTime: normalized, timeZone };
}

/**
 * Add `durationMinutes` to a normalized start object when no explicit `endTime` is provided.
 */
export function computeDefaultEnd(startObj, durationMinutes = 60, timeZone = DEFAULT_TIMEZONE) {
  if (!startObj) return null;
  if (startObj.date) {
    // All-day event: end date is exclusive (next day)
    const d = new Date(`${startObj.date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    return { date: d.toISOString().slice(0, 10) };
  }
  const ms = new Date(startObj.dateTime).getTime();
  if (Number.isNaN(ms)) return null;
  const endDate = new Date(ms + durationMinutes * 60 * 1000);
  return { dateTime: endDate.toISOString(), timeZone };
}

/**
 * Normalize an attendee list (`["a@b.com", { email: "c@d.com" }]`) into Calendar API format.
 */
export function normalizeAttendees(attendees) {
  if (!Array.isArray(attendees)) return undefined;
  const cleaned = attendees
    .map((a) => {
      if (typeof a === 'string') return { email: a.trim() };
      if (a && typeof a === 'object' && a.email) return { email: String(a.email).trim(), displayName: a.displayName };
      return null;
    })
    .filter((a) => a && a.email && a.email.includes('@'));
  return cleaned;
}

/**
 * Format a raw Google Calendar Event resource into a compact summary for the LLM.
 */
export function formatCalendarEvent(ev) {
  if (!ev) return null;
  const meetEntry = (ev.conferenceData?.entryPoints || []).find((ep) => ep.entryPointType === 'video');
  return {
    id: ev.id,
    summary: ev.summary || '(No title)',
    start: ev.start?.dateTime || ev.start?.date || '',
    end: ev.end?.dateTime || ev.end?.date || '',
    allDay: Boolean(ev.start?.date && !ev.start?.dateTime),
    location: ev.location || '',
    description: ev.description || '',
    attendees: (ev.attendees || []).map((a) => ({
      email: a.email,
      name: a.displayName || '',
      status: a.responseStatus || 'needsAction',
    })),
    meetLink: ev.hangoutLink || meetEntry?.uri || '',
    htmlLink: ev.htmlLink || '',
    status: ev.status || 'confirmed',
  };
}

export class GoogleCalendarClient {
  constructor({
    calendarApi = null,
    calendarId = process.env.GOOGLE_CALENDAR_ID || DEFAULT_CALENDAR_ID,
    timeZone = process.env.TIMEZONE || DEFAULT_TIMEZONE,
  } = {}) {
    this.calendarApi = calendarApi;
    this.calendarId = calendarId;
    this.timeZone = timeZone;
  }

  isConfigured() {
    return Boolean(this.calendarApi || isGoogleOAuthConfigured());
  }

  _ensureApi() {
    if (this.calendarApi) return this.calendarApi;
    const auth = createGoogleOAuthClient();
    if (!auth) {
      throw new Error(
        'Google Calendar is not connected yet. Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_REFRESH_TOKEN (run `npm run auth-google`).'
      );
    }
    this.calendarApi = google.calendar({ version: 'v3', auth });
    return this.calendarApi;
  }

  async listEvents({
    timeMin,
    timeMax,
    query = '',
    maxResults = 20,
    timeZone = this.timeZone,
  } = {}) {
    const api = this._ensureApi();
    const params = {
      calendarId: this.calendarId,
      singleEvents: true,
      orderBy: 'startTime',
      maxResults: Math.min(Math.max(1, Number(maxResults) || 20), 50),
      timeZone,
    };

    if (timeMin) {
      const norm = normalizeCalendarDateTime(timeMin, timeZone);
      params.timeMin = norm.dateTime || `${norm.date}T00:00:00${DEFAULT_UTC_OFFSET}`;
    }
    if (timeMax) {
      const norm = normalizeCalendarDateTime(timeMax, timeZone);
      params.timeMax = norm.dateTime || `${norm.date}T23:59:59${DEFAULT_UTC_OFFSET}`;
    }
    if (query) {
      params.q = String(query).trim();
    }

    const res = await api.events.list(params);
    return (res.data.items || []).map(formatCalendarEvent);
  }

  async getEvent(eventId) {
    const api = this._ensureApi();
    const res = await api.events.get({
      calendarId: this.calendarId,
      eventId,
    });
    return formatCalendarEvent(res.data);
  }

  async createEvent({
    summary,
    startTime,
    endTime,
    durationMinutes = 60,
    description = '',
    location = '',
    attendees = [],
    addMeetLink = false,
    timeZone = this.timeZone,
    sendUpdates = 'all',
  }) {
    if (!summary) throw new Error('Event summary/title is required.');
    if (!startTime) throw new Error('Event start_time is required.');

    const api = this._ensureApi();
    const startObj = normalizeCalendarDateTime(startTime, timeZone);
    const endObj = endTime
      ? normalizeCalendarDateTime(endTime, timeZone)
      : computeDefaultEnd(startObj, durationMinutes, timeZone);

    const requestBody = {
      summary: String(summary).trim(),
      start: startObj,
      end: endObj,
    };
    if (description) requestBody.description = String(description);
    if (location) requestBody.location = String(location);

    const normalizedAttendees = normalizeAttendees(attendees);
    if (normalizedAttendees && normalizedAttendees.length > 0) {
      requestBody.attendees = normalizedAttendees;
    }

    const insertParams = {
      calendarId: this.calendarId,
      requestBody,
      sendUpdates: normalizedAttendees && normalizedAttendees.length > 0 ? sendUpdates : 'none',
    };

    if (addMeetLink) {
      insertParams.conferenceDataVersion = 1;
      requestBody.conferenceData = {
        createRequest: {
          requestId: `pesa-${crypto.randomUUID()}`,
          conferenceSolutionKey: { type: 'hangoutsMeet' },
        },
      };
    }

    const res = await api.events.insert(insertParams);
    return formatCalendarEvent(res.data);
  }

  async updateEvent({
    eventId,
    summary,
    startTime,
    endTime,
    durationMinutes,
    description,
    location,
    attendees,
    timeZone = this.timeZone,
    sendUpdates = 'all',
  }) {
    if (!eventId) throw new Error('event_id is required to update a calendar event.');
    const api = this._ensureApi();

    // Fetch existing event so we preserve duration if only startTime changes
    const existingRes = await api.events.get({
      calendarId: this.calendarId,
      eventId,
    });
    const existing = existingRes.data;

    const patchBody = {};
    if (summary !== undefined) patchBody.summary = String(summary).trim();
    if (description !== undefined) patchBody.description = String(description);
    if (location !== undefined) patchBody.location = String(location);

    if (attendees !== undefined) {
      patchBody.attendees = normalizeAttendees(attendees) || [];
    }

    if (startTime !== undefined) {
      const newStart = normalizeCalendarDateTime(startTime, timeZone);
      patchBody.start = newStart;

      if (endTime !== undefined) {
        patchBody.end = normalizeCalendarDateTime(endTime, timeZone);
      } else if (durationMinutes) {
        patchBody.end = computeDefaultEnd(newStart, durationMinutes, timeZone);
      } else if (existing?.start?.dateTime && existing?.end?.dateTime && newStart.dateTime) {
        const origDurationMins = Math.max(
          15,
          Math.round((new Date(existing.end.dateTime).getTime() - new Date(existing.start.dateTime).getTime()) / 60000)
        );
        patchBody.end = computeDefaultEnd(newStart, origDurationMins, timeZone);
      } else {
        patchBody.end = computeDefaultEnd(newStart, 60, timeZone);
      }
    } else if (endTime !== undefined) {
      patchBody.end = normalizeCalendarDateTime(endTime, timeZone);
    }

    const hasAttendees =
      (patchBody.attendees && patchBody.attendees.length > 0) ||
      (existing?.attendees && existing.attendees.length > 0);

    const res = await api.events.patch({
      calendarId: this.calendarId,
      eventId,
      requestBody: patchBody,
      sendUpdates: hasAttendees ? sendUpdates : 'none',
    });

    return formatCalendarEvent(res.data);
  }

  async deleteEvent({ eventId, sendUpdates = 'all' }) {
    if (!eventId) throw new Error('event_id is required to delete a calendar event.');
    const api = this._ensureApi();
    await api.events.delete({
      calendarId: this.calendarId,
      eventId,
      sendUpdates,
    });
    return { deleted: true, eventId };
  }
}
