const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");

const { createService } = require("../src/services/productivityService");

test("productivity service stores connection and hides raw token in reads", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "sam-productivity-"));
  const statePath = path.join(tmpDir, "productivity-state.json");
  const service = createService(statePath, {});

  await service.connect({
    provider: "google",
    accountLabel: "Work",
    accessToken: "secret-token",
    calendarId: "primary",
  });

  const workspace = await service.getWorkspace();
  assert.equal(workspace.state.connection.provider, "google");
  assert.equal(workspace.state.connection.accountLabel, "Work");
  assert.equal(workspace.state.connection.hasAccessToken, true);
  assert.equal(workspace.state.connection.accessToken, "***configured***");
});

test("productivity service syncs email and meetings through provider adapters", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "sam-productivity-sync-"));
  const statePath = path.join(tmpDir, "productivity-state.json");
  const service = createService(statePath, {
    async googleListEmails() {
      return [{ id: "mail-1", subject: "Inbox item", from: "a@example.com", receivedAt: "2026-03-17T15:00:00.000Z" }];
    },
    async googleListMeetings() {
      return [{ id: "meeting-1", title: "Planning", start: "2026-03-18T15:00:00.000Z", end: "2026-03-18T15:30:00.000Z", provider: "google" }];
    },
    async googleCreateMeeting() {
      throw new Error("not used");
    },
  });

  await service.connect({
    provider: "google",
    accountLabel: "Work",
    accessToken: "secret-token",
  });

  const workspace = await service.syncWorkspace();
  assert.equal(workspace.emails.length, 1);
  assert.equal(workspace.meetings.length, 1);
  assert.equal(workspace.state.connection.lastSyncError, "");
});

test("productivity service falls back to local manual meetings when disconnected", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "sam-productivity-manual-"));
  const statePath = path.join(tmpDir, "productivity-state.json");
  const service = createService(statePath, {});

  const result = await service.createMeeting({
    title: "Local planning block",
    start: "2026-03-18T16:00:00.000Z",
    end: "2026-03-18T16:30:00.000Z",
    attendees: "one@example.com, two@example.com",
  });

  assert.equal(result.source, "manual");

  const workspace = await service.getWorkspace();
  assert.equal(workspace.meetings.length, 1);
  assert.equal(workspace.meetings[0].provider, "manual");
  assert.deepEqual(workspace.meetings[0].attendees, ["one@example.com", "two@example.com"]);
});
