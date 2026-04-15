const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");

const {
  createService,
  DEFAULT_ROOM_ID,
} = require("../src/services/collaborationRoomService");

test("collaboration room service initializes default room and supports updates", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "sam-collab-room-"));
  const statePath = path.join(tmpDir, "room-state.json");
  const service = createService(statePath);

  const rooms = await service.listRooms();
  assert.equal(rooms.length, 1);
  assert.equal(rooms[0].id, DEFAULT_ROOM_ID);

  const initialRoom = await service.getRoom(DEFAULT_ROOM_ID);
  assert.deepEqual(
    initialRoom.agents.map((entry) => entry.name),
    ["SAM", "Codex", "Gemini", "Claude"]
  );
  assert.equal(initialRoom.name, "The Command Center");
  assert.equal(initialRoom.commandCenter.permissionPolicy.pcChangeApprovalRequired, true);
  assert.equal(initialRoom.commandCenter.twitchPolicy.channelName, "samandjacklive");

  const agent = await service.upsertAgent(DEFAULT_ROOM_ID, {
    name: "Claude",
    role: "reviewer",
    notes: "Finds edge cases before merge.",
  });
  assert.equal(agent.name, "Claude");

  const message = await service.addMessage(DEFAULT_ROOM_ID, {
    authorId: agent.id,
    authorName: agent.name,
    type: "handoff",
    body: "Review the fallback responder for repeated phrases.",
  });
  assert.equal(message.type, "handoff");

  const task = await service.addTask(DEFAULT_ROOM_ID, {
    title: "Audit fallback responder repetition",
    ownerAgentId: agent.id,
    priority: "high",
  });
  assert.equal(task.status, "open");

  const updatedTask = await service.updateTask(DEFAULT_ROOM_ID, task.id, {
    status: "active",
  });
  assert.equal(updatedTask.status, "active");

  const decision = await service.addDecision(DEFAULT_ROOM_ID, {
    authorName: "Claude",
    summary: "Keep the room file-backed for local-first coordination.",
    rationale: "It avoids extra setup and works with simple localhost calls.",
  });
  assert.match(decision.summary, /file-backed/i);

  const room = await service.getRoom(DEFAULT_ROOM_ID);
  assert.equal(room.agents.some((entry) => entry.name === "Claude"), true);
  assert.equal(room.messages.some((entry) => entry.id === message.id), true);
  assert.equal(room.tasks.some((entry) => entry.id === task.id), true);
  assert.equal(room.decisions.some((entry) => entry.id === decision.id), true);
});

test("dispatchRequest fans one request out to all active agents", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "sam-collab-room-dispatch-"));
  const statePath = path.join(tmpDir, "room-state.json");
  const service = createService(statePath);

  const result = await service.dispatchRequest(DEFAULT_ROOM_ID, {
    authorName: "Operator",
    body: "Work together on a better memory system for Sam.",
    priority: "high",
  });

  const room = await service.getRoom(DEFAULT_ROOM_ID);
  const gemini = room.agents.find((entry) => entry.id === "gemini");
  const claude = room.agents.find((entry) => entry.id === "claude");

  assert.equal(result.dispatch.targetAgentIds.includes("codex"), true);
  assert.equal(result.dispatch.targetAgentIds.includes(gemini.id), true);
  assert.equal(result.dispatch.targetAgentIds.includes(claude.id), true);
  assert.equal(result.dispatch.targetAgentIds.includes("sam"), true);
  assert.equal(result.tasks.length, 4);

  assert.equal(room.messages.some((entry) => entry.type === "dispatch"), true);
  assert.equal(room.tasks.filter((entry) => entry.dispatchId === result.dispatch.id).length, 4);
});

test("approval requests can be created and resolved", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "sam-collab-room-approval-"));
  const statePath = path.join(tmpDir, "room-state.json");
  const service = createService(statePath);

  const agent = await service.upsertAgent(DEFAULT_ROOM_ID, {
    name: "Claude",
    role: "reviewer",
    status: "active",
  });

  const approval = await service.requestApproval(DEFAULT_ROOM_ID, {
    agentId: agent.id,
    agentName: agent.name,
    title: "Install a package",
    details: "Needs approval before changing dependencies.",
  });

  assert.equal(approval.status, "pending");

  const resolved = await service.resolveApproval(DEFAULT_ROOM_ID, approval.id, {
    status: "approved",
    resolvedBy: "Operator",
    resolutionNotes: "Allowed for this task.",
  });

  assert.equal(resolved.status, "approved");
  assert.equal(resolved.resolvedBy, "Operator");

  const room = await service.getRoom(DEFAULT_ROOM_ID);
  assert.equal(room.approvals.some((entry) => entry.id === approval.id), true);
  assert.equal(room.activity.some((entry) => /Approved request/i.test(entry.summary)), true);
});

test("agents can send directed messages to each other", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "sam-collab-room-convo-"));
  const statePath = path.join(tmpDir, "room-state.json");
  const service = createService(statePath);

  const gemini = await service.upsertAgent(DEFAULT_ROOM_ID, {
    name: "Gemini",
    role: "planner",
    status: "active",
  });
  const claud = await service.upsertAgent(DEFAULT_ROOM_ID, {
    name: "Claude",
    role: "reviewer",
    status: "active",
  });

  const conversation = await service.sendAgentMessage(DEFAULT_ROOM_ID, {
    fromAgentId: gemini.id,
    fromAgentName: gemini.name,
    toAgentId: claud.id,
    toAgentName: claud.name,
    requestedBy: "Operator",
    body: "Review my plan before ChatGPT implements it.",
  });

  assert.equal(conversation.fromAgentName, "Gemini");
  assert.equal(conversation.toAgentName, "Claude");

  const room = await service.getRoom(DEFAULT_ROOM_ID);
  assert.equal(room.conversations.some((entry) => entry.id === conversation.id), true);
  assert.equal(room.messages.some((entry) => entry.type === "agent-message"), true);
});

test("agent runtime status and room health reflect bridge readiness", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "sam-collab-room-health-"));
  const statePath = path.join(tmpDir, "room-state.json");
  const service = createService(statePath);

  let health = await service.getRoomHealth(DEFAULT_ROOM_ID);
  assert.equal(health.totalAgents, 4);
  assert.equal(health.orchestrationReady, false);

  for (const agent of health.agents) {
    await service.updateAgentRuntime(DEFAULT_ROOM_ID, agent.id, {
      connectionMode: "workspace",
      bridgeStatus: "connected",
      endpoint: `${agent.name} in VS Code`,
      apiConfigured: true,
      permissionsMode: "manual",
    });
    await service.recordHeartbeat(DEFAULT_ROOM_ID, agent.id, {
      summary: `${agent.name} runtime heartbeat`,
      bridgeStatus: "connected",
    });
  }

  health = await service.getRoomHealth(DEFAULT_ROOM_ID);
  assert.equal(health.connectedAgents, 4);
  assert.equal(health.configuredAgents, 4);
  assert.equal(health.readyAgents, 4);
  assert.equal(health.allConnected, true);
  assert.equal(health.allConfigured, true);
  assert.equal(health.orchestrationReady, true);
});

test("legacy agent aliases migrate to canonical command center roster", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "sam-collab-room-legacy-"));
  const statePath = path.join(tmpDir, "room-state.json");
  const legacyState = {
    version: 1,
    rooms: [
      {
        id: DEFAULT_ROOM_ID,
        name: "Sam Improvement Room",
        purpose: "Legacy room",
        protocol: [],
        createdAt: "2026-03-01T00:00:00.000Z",
        updatedAt: "2026-03-01T00:00:00.000Z",
        agents: [
          { id: "chatgpt", name: "ChatGPT", role: "builder", status: "active", notes: "" },
          { id: "claud", name: "Claud", role: "reviewer", status: "active", notes: "" },
        ],
        messages: [],
        tasks: [{ id: "task-1", title: "Legacy task", ownerAgentId: "chatgpt", status: "open" }],
        decisions: [],
        dispatches: [],
        activity: [],
        approvals: [{ id: "approval-1", agentId: "claud", agentName: "Claud", title: "Legacy approval", status: "pending" }],
        conversations: [],
      },
    ],
  };

  await fs.writeFile(statePath, JSON.stringify(legacyState, null, 2));
  const service = createService(statePath);
  const room = await service.getRoom(DEFAULT_ROOM_ID);

  assert.equal(room.name, "The Command Center");
  assert.equal(room.agents.some((entry) => entry.id === "codex" && entry.name === "Codex"), true);
  assert.equal(room.agents.some((entry) => entry.id === "claude" && entry.name === "Claude"), true);
  assert.equal(room.agents.some((entry) => entry.id === "sam" && entry.name === "SAM"), true);
  assert.equal(room.tasks[0].ownerAgentId, "codex");
  assert.equal(room.approvals[0].agentId, "claude");
});

test("command center learning and permission policy can be updated", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "sam-collab-room-command-center-"));
  const statePath = path.join(tmpDir, "room-state.json");
  const service = createService(statePath);

  const learningItem = await service.addLearningItem(DEFAULT_ROOM_ID, {
    summary: "Viewer thinks pineapple belongs on pizza.",
    subject: "pizza",
    learnedByAgentId: "sam",
    sourceKind: "twitch",
    sourceLabel: "samandjacklive chat",
    sourceRef: "viewer opinion",
    trustMode: "context-only",
    retentionMode: "stream",
  });

  assert.equal(learningItem.reviewStatus, "pending");
  assert.equal(learningItem.sourceKind, "twitch");

  const reviewed = await service.reviewLearningItem(DEFAULT_ROOM_ID, learningItem.id, {
    reviewStatus: "approved",
    retentionMode: "long-term",
    trustMode: "approved",
    reviewedBy: "Operator",
    reviewNotes: "Keep as viewer preference context.",
  });

  assert.equal(reviewed.reviewStatus, "approved");
  assert.equal(reviewed.retentionMode, "long-term");
  assert.equal(reviewed.trustMode, "approved");

  const permissionPolicy = await service.updatePermissionPolicy(DEFAULT_ROOM_ID, {
    pcChangeApprovalRequired: true,
    allowWithoutAskingUntilRevoked: false,
    updatedBy: "Operator",
  });

  assert.equal(permissionPolicy.pcChangeApprovalRequired, true);
  assert.equal(permissionPolicy.allowWithoutAskingUntilRevoked, false);

  const commandCenter = await service.getCommandCenter(DEFAULT_ROOM_ID);
  assert.equal(commandCenter.roomName, "The Command Center");
  assert.equal(commandCenter.learningItems.some((entry) => entry.id === learningItem.id), true);
  assert.equal(commandCenter.twitchPolicy.channelName, "samandjacklive");
  assert.equal(commandCenter.permissionPolicy.pcChangeApprovalRequired, true);
});
