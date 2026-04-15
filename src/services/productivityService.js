const fs = require("fs/promises");
const path = require("path");
const { config } = require("../config");

const SUPPORTED_PROVIDERS = ["google", "microsoft"];

function nowIso() {
  return new Date().toISOString();
}

function createDefaultState() {
  return {
    version: 1,
    connection: {
      provider: "",
      accountLabel: "",
      accessToken: "",
      calendarId: "primary",
      status: "disconnected",
      updatedAt: "",
      lastSyncedAt: "",
      lastSyncError: "",
    },
    cache: {
      emails: [],
      meetings: [],
    },
    manualMeetings: [],
  };
}

function sanitizeState(state) {
  return {
    ...state,
    connection: {
      ...state.connection,
      accessToken: state.connection.accessToken ? "***configured***" : "",
      hasAccessToken: Boolean(state.connection.accessToken),
    },
  };
}

function parseJsonSafe(text) {
  try {
    return JSON.parse(text);
  } catch (_error) {
    return null;
  }
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, options);
  const text = await response.text();
  const json = parseJsonSafe(text);

  if (!response.ok) {
    const message =
      json?.error?.message ||
      json?.error_description ||
      json?.message ||
      text ||
      `Request failed: ${response.status}`;
    const error = new Error(message);
    error.statusCode = response.status;
    throw error;
  }

  return json;
}

function baseHeaders(accessToken) {
  return {
    Authorization: `Bearer ${accessToken}`,
    "Content-Type": "application/json",
  };
}

function mapGoogleHeaders(headers = []) {
  const byName = new Map(headers.map((entry) => [String(entry.name || "").toLowerCase(), entry.value || ""]));
  return {
    subject: byName.get("subject") || "(no subject)",
    from: byName.get("from") || "Unknown sender",
  };
}

function sortByStart(items) {
  return [...items].sort((left, right) => String(left.start || "").localeCompare(String(right.start || "")));
}

const defaultProviders = {
  async googleListEmails(connection, limits) {
    const list = await fetchJson(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages?labelIds=INBOX&maxResults=${limits.maxEmails}`,
      { headers: baseHeaders(connection.accessToken) }
    );

    const ids = Array.isArray(list.messages) ? list.messages.map((entry) => entry.id).filter(Boolean) : [];
    const messages = [];
    for (const id of ids) {
      const detail = await fetchJson(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=Subject&metadataHeaders=From`, {
        headers: baseHeaders(connection.accessToken),
      });
      const headers = mapGoogleHeaders(detail.payload?.headers);
      messages.push({
        id: detail.id,
        subject: headers.subject,
        from: headers.from,
        receivedAt: detail.internalDate ? new Date(Number(detail.internalDate)).toISOString() : nowIso(),
        snippet: detail.snippet || "",
        provider: "google",
      });
    }
    return messages;
  },

  async googleListMeetings(connection, limits) {
    const calendarId = encodeURIComponent(connection.calendarId || "primary");
    const timeMin = new Date().toISOString();
    const timeMax = new Date(Date.now() + limits.syncWindowDays * 24 * 60 * 60 * 1000).toISOString();
    const response = await fetchJson(
      `https://www.googleapis.com/calendar/v3/calendars/${calendarId}/events?singleEvents=true&orderBy=startTime&timeMin=${encodeURIComponent(timeMin)}&timeMax=${encodeURIComponent(timeMax)}&maxResults=25`,
      { headers: baseHeaders(connection.accessToken) }
    );

    return Array.isArray(response.items)
      ? response.items.map((entry) => ({
          id: entry.id,
          title: entry.summary || "(untitled meeting)",
          start: entry.start?.dateTime || entry.start?.date || "",
          end: entry.end?.dateTime || entry.end?.date || "",
          location: entry.location || "",
          attendees: Array.isArray(entry.attendees) ? entry.attendees.map((item) => item.email).filter(Boolean) : [],
          provider: "google",
        }))
      : [];
  },

  async googleCreateMeeting(connection, payload) {
    const calendarId = encodeURIComponent(connection.calendarId || "primary");
    const created = await fetchJson(
      `https://www.googleapis.com/calendar/v3/calendars/${calendarId}/events`,
      {
        method: "POST",
        headers: baseHeaders(connection.accessToken),
        body: JSON.stringify({
          summary: payload.title,
          description: payload.description || "",
          location: payload.location || "",
          start: { dateTime: payload.start, timeZone: payload.timeZone || "America/Phoenix" },
          end: { dateTime: payload.end, timeZone: payload.timeZone || "America/Phoenix" },
          attendees: (payload.attendees || []).map((email) => ({ email })),
        }),
      }
    );

    return {
      id: created.id,
      title: created.summary || payload.title,
      start: created.start?.dateTime || payload.start,
      end: created.end?.dateTime || payload.end,
      location: created.location || payload.location || "",
      attendees: Array.isArray(created.attendees) ? created.attendees.map((item) => item.email).filter(Boolean) : payload.attendees || [],
      provider: "google",
    };
  },

  async microsoftListEmails(connection, limits) {
    const response = await fetchJson(
      `https://graph.microsoft.com/v1.0/me/mailFolders/Inbox/messages?$top=${limits.maxEmails}&$select=id,subject,from,receivedDateTime,bodyPreview,isRead&$orderby=receivedDateTime DESC`,
      { headers: baseHeaders(connection.accessToken) }
    );

    return Array.isArray(response.value)
      ? response.value.map((entry) => ({
          id: entry.id,
          subject: entry.subject || "(no subject)",
          from: entry.from?.emailAddress?.address || "Unknown sender",
          receivedAt: entry.receivedDateTime || "",
          snippet: entry.bodyPreview || "",
          provider: "microsoft",
        }))
      : [];
  },

  async microsoftListMeetings(connection, limits) {
    const startDateTime = new Date().toISOString();
    const endDateTime = new Date(Date.now() + limits.syncWindowDays * 24 * 60 * 60 * 1000).toISOString();
    const response = await fetchJson(
      `https://graph.microsoft.com/v1.0/me/calendarView?startDateTime=${encodeURIComponent(startDateTime)}&endDateTime=${encodeURIComponent(endDateTime)}&$top=25`,
      { headers: baseHeaders(connection.accessToken) }
    );

    return Array.isArray(response.value)
      ? response.value.map((entry) => ({
          id: entry.id,
          title: entry.subject || "(untitled meeting)",
          start: entry.start?.dateTime || "",
          end: entry.end?.dateTime || "",
          location: entry.location?.displayName || "",
          attendees: Array.isArray(entry.attendees)
            ? entry.attendees.map((item) => item.emailAddress?.address).filter(Boolean)
            : [],
          provider: "microsoft",
        }))
      : [];
  },

  async microsoftCreateMeeting(connection, payload) {
    const created = await fetchJson("https://graph.microsoft.com/v1.0/me/events", {
      method: "POST",
      headers: baseHeaders(connection.accessToken),
      body: JSON.stringify({
        subject: payload.title,
        body: {
          contentType: "text",
          content: payload.description || "",
        },
        start: {
          dateTime: payload.start,
          timeZone: payload.timeZone || "America/Phoenix",
        },
        end: {
          dateTime: payload.end,
          timeZone: payload.timeZone || "America/Phoenix",
        },
        location: {
          displayName: payload.location || "",
        },
        attendees: (payload.attendees || []).map((email) => ({
          emailAddress: { address: email },
          type: "required",
        })),
      }),
    });

    return {
      id: created.id,
      title: created.subject || payload.title,
      start: created.start?.dateTime || payload.start,
      end: created.end?.dateTime || payload.end,
      location: created.location?.displayName || payload.location || "",
      attendees: Array.isArray(created.attendees)
        ? created.attendees.map((item) => item.emailAddress?.address).filter(Boolean)
        : payload.attendees || [],
      provider: "microsoft",
    };
  },
};

function selectProviderAdapters(provider, providers) {
  if (provider === "google") {
    return {
      listEmails: providers.googleListEmails,
      listMeetings: providers.googleListMeetings,
      createMeeting: providers.googleCreateMeeting,
    };
  }
  if (provider === "microsoft") {
    return {
      listEmails: providers.microsoftListEmails,
      listMeetings: providers.microsoftListMeetings,
      createMeeting: providers.microsoftCreateMeeting,
    };
  }
  return null;
}

function createService(customStatePath = config.productivity.statePath, providers = defaultProviders) {
  const statePath = customStatePath;

  async function ensureStateFile() {
    await fs.mkdir(path.dirname(statePath), { recursive: true });
    try {
      await fs.access(statePath);
    } catch (_error) {
      await fs.writeFile(statePath, JSON.stringify(createDefaultState(), null, 2));
    }
  }

  async function readState() {
    await ensureStateFile();
    const raw = await fs.readFile(statePath, "utf8");
    return JSON.parse(raw);
  }

  async function writeState(state) {
    await fs.mkdir(path.dirname(statePath), { recursive: true });
    await fs.writeFile(statePath, JSON.stringify(state, null, 2));
  }

  function combinedMeetings(state) {
    return sortByStart([...(state.cache?.meetings || []), ...(state.manualMeetings || [])]);
  }

  async function getWorkspace() {
    const state = await readState();
    return {
      state: sanitizeState(state),
      emails: state.cache?.emails || [],
      meetings: combinedMeetings(state),
    };
  }

  async function connect(payload) {
    const provider = String(payload.provider || "").trim().toLowerCase();
    if (!SUPPORTED_PROVIDERS.includes(provider)) {
      const error = new Error("provider must be google or microsoft");
      error.statusCode = 400;
      throw error;
    }
    if (!payload.accessToken) {
      const error = new Error("accessToken is required");
      error.statusCode = 400;
      throw error;
    }

    const state = await readState();
    state.connection = {
      provider,
      accountLabel: payload.accountLabel || "",
      accessToken: payload.accessToken,
      calendarId: payload.calendarId || "primary",
      status: "connected",
      updatedAt: nowIso(),
      lastSyncedAt: "",
      lastSyncError: "",
    };
    await writeState(state);
    return sanitizeState(state);
  }

  async function disconnect() {
    const state = await readState();
    state.connection = {
      provider: "",
      accountLabel: "",
      accessToken: "",
      calendarId: "primary",
      status: "disconnected",
      updatedAt: nowIso(),
      lastSyncedAt: state.connection?.lastSyncedAt || "",
      lastSyncError: "",
    };
    state.cache = {
      emails: [],
      meetings: [],
    };
    await writeState(state);
    return sanitizeState(state);
  }

  async function syncWorkspace() {
    const state = await readState();
    const provider = state.connection?.provider;
    const adapters = selectProviderAdapters(provider, providers);
    if (!adapters || !state.connection?.accessToken) {
      const error = new Error("Connect a Google or Microsoft account before syncing.");
      error.statusCode = 400;
      throw error;
    }

    const limits = {
      syncWindowDays: config.productivity.syncWindowDays,
      maxEmails: config.productivity.maxEmails,
    };

    try {
      const [emails, meetings] = await Promise.all([
        adapters.listEmails(state.connection, limits),
        adapters.listMeetings(state.connection, limits),
      ]);
      state.cache = {
        emails: Array.isArray(emails) ? emails : [],
        meetings: Array.isArray(meetings) ? meetings : [],
      };
      state.connection.lastSyncedAt = nowIso();
      state.connection.lastSyncError = "";
      await writeState(state);
      return {
        state: sanitizeState(state),
        emails: state.cache.emails,
        meetings: combinedMeetings(state),
      };
    } catch (error) {
      state.connection.lastSyncError = error.message;
      await writeState(state);
      throw error;
    }
  }

  async function createMeeting(payload) {
    if (!payload.title || !payload.start || !payload.end) {
      const error = new Error("title, start, and end are required");
      error.statusCode = 400;
      throw error;
    }

    const attendees = Array.isArray(payload.attendees)
      ? payload.attendees
      : String(payload.attendees || "")
          .split(/[\n,;]/)
          .map((entry) => entry.trim())
          .filter(Boolean);

    const state = await readState();
    const provider = state.connection?.provider;
    const adapters = selectProviderAdapters(provider, providers);

    if (adapters && state.connection?.accessToken) {
      const createdMeeting = await adapters.createMeeting(state.connection, {
        ...payload,
        attendees,
      });
      state.cache.meetings = sortByStart([createdMeeting, ...(state.cache.meetings || [])]);
      state.connection.lastSyncedAt = nowIso();
      state.connection.lastSyncError = "";
      await writeState(state);
      return {
        meeting: createdMeeting,
        source: "provider",
      };
    }

    const meeting = {
      id: `manual-${Date.now()}`,
      title: payload.title,
      start: payload.start,
      end: payload.end,
      location: payload.location || "",
      attendees,
      provider: "manual",
      description: payload.description || "",
    };
    state.manualMeetings = sortByStart([meeting, ...(state.manualMeetings || [])]);
    await writeState(state);
    return {
      meeting,
      source: "manual",
    };
  }

  return {
    getWorkspace,
    connect,
    disconnect,
    syncWorkspace,
    createMeeting,
  };
}

const productivityService = createService();

module.exports = {
  createDefaultState,
  createService,
  productivityService,
  SUPPORTED_PROVIDERS,
};
