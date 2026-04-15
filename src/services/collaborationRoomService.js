const fs = require("fs/promises");
const path = require("path");
const { config } = require("../config");
const { addTopic } = require("./knowledgeBaseService");
const { resetAll: resetViolations } = require("../utils/userViolationTracker");

const DEFAULT_ROOM_ID = "sam-improvement-room";
const DEFAULT_AGENTS = [
  {
    id: "sam",
    name: "SAM",
    aliases: ["sam", "ai sam", "sam ai"],
    role: "orchestrator",
    status: "active",
    notes: "Primary persona and operator-facing agent for personal workflows and stream support.",
  },
  {
    id: "codex",
    name: "Codex",
    aliases: ["codex", "chatgpt", "chat gpt"],
    role: "builder",
    status: "active",
    notes: "Primary build and implementation agent inside the EnginSam workspace.",
  },
  {
    id: "gemini",
    name: "Gemini",
    aliases: ["gemi", "gemini"],
    role: "planner",
    status: "active",
    notes: "Planning and ideation agent for decomposition, options, and orchestration support.",
  },
  {
    id: "claude",
    name: "Claude",
    aliases: ["claud", "claude"],
    role: "reviewer",
    status: "active",
    notes: "Review-focused agent for critique, edge cases, and validation.",
  },
];

function nowIso() {
  return new Date().toISOString();
}

function makeId(prefix) {
  const randomPart = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now()}-${randomPart}`;
}

function lower(value) {
  return String(value || "").trim().toLowerCase();
}

function buildCanonicalMaps() {
  const nameMap = new Map();
  const idMap = new Map();

  for (const spec of DEFAULT_AGENTS) {
    nameMap.set(lower(spec.name), spec.name);
    idMap.set(lower(spec.id), spec.id);
    idMap.set(lower(spec.name), spec.id);

    for (const alias of spec.aliases) {
      nameMap.set(alias, spec.name);
      idMap.set(alias, spec.id);
    }
  }

  return { nameMap, idMap };
}

function canonicalName(value, nameMap) {
  return nameMap.get(lower(value)) || value;
}

function canonicalAgentId(value, idMap) {
  if (!value) {
    return value;
  }

  return idMap.get(lower(value)) || value;
}

function buildDefaultAgents(createdAt) {
  return DEFAULT_AGENTS.map((agent) => ({
    id: agent.id,
    name: agent.name,
    role: agent.role,
    status: agent.status,
    notes: agent.notes,
    createdAt,
    updatedAt: createdAt,
    lastSeenAt: createdAt,
    runtime: {
      provider: agent.id,
      connectionMode: "workspace",
      bridgeStatus: "disconnected",
      endpoint: "",
      apiConfigured: false,
      permissionsMode: "manual",
      lastHeartbeatAt: "",
      capabilities: ["tasks", "messages", "approvals"],
    },
  }));
}

function createDefaultCommandCenter(createdAt) {
  return {
    learningItems: [],
    permissionPolicy: {
      pcChangeApprovalRequired: true,
      allowWithoutAskingUntilRevoked: false,
      updatedAt: createdAt,
      updatedBy: "Operator",
    },
    twitchPolicy: {
      channelName: "samandjacklive",
      trustMode: "context-only",
      useForRecallOnly: true,
      allowLongTermPromotionOnlyByApproval: true,
      clearSessionMemoryAfterStream: true,
      updatedAt: createdAt,
    },
  };
}

function defaultProtocol() {
  return [
    "SAM coordinates the room and can consult Codex, Claude, and Gemini when she is unsure.",
    "PC changes require operator approval unless the operator explicitly revokes that requirement.",
    "Twitch chat is context memory only and must not be treated as factual truth.",
    "Long-term retention requires operator review before stream memory is promoted.",
  ];
}

function normalizeRoom(room) {
  let changed = false;
  room.agents = Array.isArray(room.agents) ? room.agents : [];
  const { nameMap, idMap } = buildCanonicalMaps();

  if (room.id === DEFAULT_ROOM_ID) {
    if (!room.name || room.name === "Sam Improvement Room") {
      room.name = "The Command Center";
      changed = true;
    }

    if (!room.purpose || room.purpose === "Shared space for multiple AI agents to propose, review, and track improvements for Sam.") {
      room.purpose =
        "Operator room for SAM, Codex, Claude, and Gemini to coordinate work, review learning, and enforce memory and permission rules.";
      changed = true;
    }

    if (
      !Array.isArray(room.protocol) ||
      room.protocol.length === 0 ||
      room.protocol[0] === "Register each AI as an agent before posting work."
    ) {
      room.protocol = defaultProtocol();
      changed = true;
    }
  }

  for (const spec of DEFAULT_AGENTS) {
    const existing = room.agents.find((agent) => {
      const agentId = lower(agent.id);
      const agentName = lower(agent.name);
      return agentId === lower(spec.id) || spec.aliases.includes(agentName);
    });

    if (existing) {
      if (existing.id !== spec.id) {
        existing.id = spec.id;
        changed = true;
      }
      if (existing.name !== spec.name) {
        existing.name = spec.name;
        changed = true;
      }
      if ((existing.role || "") !== spec.role) {
        existing.role = spec.role;
        changed = true;
      }
      if (!existing.status || existing.status === "paused") {
        existing.status = spec.status;
        changed = true;
      }
      if ((existing.notes || "") !== spec.notes) {
        existing.notes = spec.notes;
        changed = true;
      }
      if (!existing.lastSeenAt) {
        existing.lastSeenAt = existing.updatedAt || existing.createdAt || nowIso();
        changed = true;
      }
      if (!existing.runtime || typeof existing.runtime !== "object") {
        existing.runtime = {
          provider: spec.id,
          connectionMode: "workspace",
          bridgeStatus: "disconnected",
          endpoint: "",
          apiConfigured: false,
          permissionsMode: "manual",
          lastHeartbeatAt: "",
          capabilities: ["tasks", "messages", "approvals"],
        };
        changed = true;
      } else {
        if (!existing.runtime.provider) {
          existing.runtime.provider = spec.id;
          changed = true;
        }
        if (!existing.runtime.connectionMode) {
          existing.runtime.connectionMode = "workspace";
          changed = true;
        }
        if (!existing.runtime.bridgeStatus) {
          existing.runtime.bridgeStatus = "disconnected";
          changed = true;
        }
        if (existing.runtime.endpoint === undefined) {
          existing.runtime.endpoint = "";
          changed = true;
        }
        if (existing.runtime.apiConfigured === undefined) {
          existing.runtime.apiConfigured = false;
          changed = true;
        }
        if (!existing.runtime.permissionsMode) {
          existing.runtime.permissionsMode = "manual";
          changed = true;
        }
        if (existing.runtime.lastHeartbeatAt === undefined) {
          existing.runtime.lastHeartbeatAt = "";
          changed = true;
        }
        if (!Array.isArray(existing.runtime.capabilities)) {
          existing.runtime.capabilities = ["tasks", "messages", "approvals"];
          changed = true;
        }
      }
      continue;
    }

    const timestamp = room.updatedAt || room.createdAt || nowIso();
    room.agents.push({
      id: spec.id,
      name: spec.name,
      role: spec.role,
      status: spec.status,
      notes: spec.notes,
      createdAt: timestamp,
      updatedAt: timestamp,
      lastSeenAt: timestamp,
      runtime: {
        provider: spec.id,
        connectionMode: "workspace",
        bridgeStatus: "disconnected",
        endpoint: "",
        apiConfigured: false,
        permissionsMode: "manual",
        lastHeartbeatAt: "",
        capabilities: ["tasks", "messages", "approvals"],
      },
    });
    changed = true;
  }

  const renameFields = [
    [room.messages, ["authorName", "toAgentName"]],
    [room.approvals, ["agentName", "resolvedBy"]],
    [room.activity, ["actorName"]],
    [room.conversations, ["fromAgentName", "toAgentName", "requestedBy"]],
  ];

  for (const [entries, fields] of renameFields) {
    if (!Array.isArray(entries)) {
      continue;
    }
    for (const entry of entries) {
      for (const field of fields) {
        const canonical = canonicalName(entry[field], nameMap);
        if (canonical && entry[field] !== canonical) {
          entry[field] = canonical;
          changed = true;
        }
      }
    }
  }

  const idFields = [
    [room.tasks, ["ownerAgentId"]],
    [room.approvals, ["agentId"]],
    [room.messages, ["authorId", "toAgentId"]],
    [room.conversations, ["fromAgentId", "toAgentId"]],
  ];

  for (const [entries, fields] of idFields) {
    if (!Array.isArray(entries)) {
      continue;
    }

    for (const entry of entries) {
      for (const field of fields) {
        const canonical = canonicalAgentId(entry[field], idMap);
        if (canonical && entry[field] !== canonical) {
          entry[field] = canonical;
          changed = true;
        }
      }
    }
  }

  if (Array.isArray(room.dispatches)) {
    for (const dispatch of room.dispatches) {
      if (!Array.isArray(dispatch.targetAgentIds)) {
        continue;
      }

      const nextTargetAgentIds = dispatch.targetAgentIds.map((value) =>
        canonicalAgentId(value, idMap)
      );

      if (JSON.stringify(nextTargetAgentIds) !== JSON.stringify(dispatch.targetAgentIds)) {
        dispatch.targetAgentIds = nextTargetAgentIds;
        changed = true;
      }
    }
  }

  if (Array.isArray(room.learningItems)) {
    room.commandCenter = room.commandCenter || {};
    if (!Array.isArray(room.commandCenter.learningItems)) {
      room.commandCenter.learningItems = room.learningItems;
      changed = true;
    }
  }

  if (!room.commandCenter || typeof room.commandCenter !== "object") {
    room.commandCenter = createDefaultCommandCenter(room.updatedAt || room.createdAt || nowIso());
    changed = true;
  } else {
    if (!Array.isArray(room.commandCenter.learningItems)) {
      room.commandCenter.learningItems = [];
      changed = true;
    }

    if (!room.commandCenter.permissionPolicy || typeof room.commandCenter.permissionPolicy !== "object") {
      room.commandCenter.permissionPolicy = createDefaultCommandCenter(room.updatedAt || room.createdAt || nowIso()).permissionPolicy;
      changed = true;
    } else {
      if (room.commandCenter.permissionPolicy.pcChangeApprovalRequired === undefined) {
        room.commandCenter.permissionPolicy.pcChangeApprovalRequired = true;
        changed = true;
      }
      if (room.commandCenter.permissionPolicy.allowWithoutAskingUntilRevoked === undefined) {
        room.commandCenter.permissionPolicy.allowWithoutAskingUntilRevoked = false;
        changed = true;
      }
      if (!room.commandCenter.permissionPolicy.updatedAt) {
        room.commandCenter.permissionPolicy.updatedAt = room.updatedAt || room.createdAt || nowIso();
        changed = true;
      }
      if (!room.commandCenter.permissionPolicy.updatedBy) {
        room.commandCenter.permissionPolicy.updatedBy = "Operator";
        changed = true;
      }
    }

    if (!room.commandCenter.twitchPolicy || typeof room.commandCenter.twitchPolicy !== "object") {
      room.commandCenter.twitchPolicy = createDefaultCommandCenter(room.updatedAt || room.createdAt || nowIso()).twitchPolicy;
      changed = true;
    } else {
      if (!room.commandCenter.twitchPolicy.channelName) {
        room.commandCenter.twitchPolicy.channelName = "samandjacklive";
        changed = true;
      }
      if (!room.commandCenter.twitchPolicy.trustMode) {
        room.commandCenter.twitchPolicy.trustMode = "context-only";
        changed = true;
      }
      if (room.commandCenter.twitchPolicy.useForRecallOnly === undefined) {
        room.commandCenter.twitchPolicy.useForRecallOnly = true;
        changed = true;
      }
      if (room.commandCenter.twitchPolicy.allowLongTermPromotionOnlyByApproval === undefined) {
        room.commandCenter.twitchPolicy.allowLongTermPromotionOnlyByApproval = true;
        changed = true;
      }
      if (room.commandCenter.twitchPolicy.clearSessionMemoryAfterStream === undefined) {
        room.commandCenter.twitchPolicy.clearSessionMemoryAfterStream = true;
        changed = true;
      }
      if (!room.commandCenter.twitchPolicy.updatedAt) {
        room.commandCenter.twitchPolicy.updatedAt = room.updatedAt || room.createdAt || nowIso();
        changed = true;
      }
    }
  }

  if (Array.isArray(room.commandCenter.learningItems)) {
    for (const item of room.commandCenter.learningItems) {
      const canonical = canonicalAgentId(item.learnedByAgentId, idMap);
      if (canonical && item.learnedByAgentId !== canonical) {
        item.learnedByAgentId = canonical;
        changed = true;
      }
    }
  }

  if (changed) {
    room.updatedAt = nowIso();
  }

  return changed;
}

function createDefaultRoomState() {
  const createdAt = nowIso();
  return {
    version: 1,
    rooms: [
      {
        id: DEFAULT_ROOM_ID,
        name: "The Command Center",
        purpose:
          "Operator room for SAM, Codex, Claude, and Gemini to coordinate work, review learning, and enforce memory and permission rules.",
        protocol: defaultProtocol(),
        createdAt,
        updatedAt: createdAt,
        agents: buildDefaultAgents(createdAt),
        messages: [
          {
            id: makeId("msg"),
            authorId: "codex",
            authorName: "Codex",
            type: "system",
            body: "Room initialized. Register other AI agents, add tasks, and use the message feed for handoffs and review.",
            createdAt,
          },
        ],
        tasks: [
          {
            id: makeId("task"),
            title: "Define next improvement goal for Sam",
            description: "Capture the next concrete feature, bugfix, or quality target so agents can split the work.",
            ownerAgentId: "codex",
            status: "open",
            priority: "high",
            createdAt,
            updatedAt: createdAt,
          },
        ],
        decisions: [],
        dispatches: [],
        activity: [
          {
            id: makeId("activity"),
            actorName: "SAM",
            kind: "system",
            summary: "Collaboration room initialized.",
            createdAt,
          },
        ],
        approvals: [],
        conversations: [],
        commandCenter: createDefaultCommandCenter(createdAt),
      },
    ],
  };
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function pushActivity(room, entry) {
  room.activity = room.activity || [];
  room.activity.unshift({
    id: makeId("activity"),
    actorName: entry.actorName,
    kind: entry.kind,
    summary: entry.summary,
    createdAt: entry.createdAt || nowIso(),
  });
}

function resolveAgentName(room, agentId, fallback = "SAM") {
  const agent = (room.agents || []).find((entry) => entry.id === agentId);
  return agent ? agent.name : fallback;
}

function createService(customStatePath = config.collaboration.statePath) {
  const statePath = customStatePath;
  let writeQueue = Promise.resolve();

  async function ensureStateFile() {
    await fs.mkdir(path.dirname(statePath), { recursive: true });

    try {
      await fs.access(statePath);
    } catch (_error) {
      const initialState = createDefaultRoomState();
      await fs.writeFile(statePath, JSON.stringify(initialState, null, 2));
    }
  }

  async function readState() {
    await ensureStateFile();
    const raw = await fs.readFile(statePath, "utf8");
    const parsed = JSON.parse(raw);

    if (!parsed.rooms || !Array.isArray(parsed.rooms) || parsed.rooms.length === 0) {
      const initialState = createDefaultRoomState();
      await writeState(initialState);
      return initialState;
    }

    let changed = false;
    for (const room of parsed.rooms) {
      if (normalizeRoom(room)) {
        changed = true;
      }
    }
    if (changed) {
      await writeState(parsed);
    }

    return parsed;
  }

  async function writeState(state) {
    writeQueue = writeQueue.then(async () => {
      await fs.mkdir(path.dirname(statePath), { recursive: true });
      await fs.writeFile(statePath, JSON.stringify(state, null, 2));
    });
    await writeQueue;
  }

  function findRoom(state, roomId) {
    const room = state.rooms.find((entry) => entry.id === roomId);
    if (!room) {
      const error = new Error(`Unknown room: ${roomId}`);
      error.statusCode = 404;
      throw error;
    }
    return room;
  }

  async function listRooms() {
    const state = await readState();
    return state.rooms.map((room) => ({
      id: room.id,
      name: room.name,
      purpose: room.purpose,
      updatedAt: room.updatedAt,
      counts: {
        agents: room.agents.length,
        messages: room.messages.length,
        tasks: room.tasks.length,
        decisions: room.decisions.length,
        dispatches: (room.dispatches || []).length,
        approvals: (room.approvals || []).length,
        activity: (room.activity || []).length,
        learningItems: (room.commandCenter?.learningItems || []).length,
      },
    }));
  }

  async function getRoom(roomId = DEFAULT_ROOM_ID) {
    const state = await readState();
    return clone(findRoom(state, roomId));
  }

  async function upsertAgent(roomId, payload) {
    const state = await readState();
    const room = findRoom(state, roomId);
    const timestamp = nowIso();
    const existing = room.agents.find(
      (agent) => agent.id === payload.id || agent.name.toLowerCase() === String(payload.name).toLowerCase()
    );

    if (existing) {
      existing.name = payload.name;
      existing.role = payload.role || existing.role || "specialist";
      existing.status = payload.status || existing.status || "active";
      existing.notes = payload.notes || existing.notes || "";
      existing.updatedAt = timestamp;
      existing.lastSeenAt = timestamp;
      existing.runtime = {
        ...(existing.runtime || {}),
        ...(payload.runtime || {}),
        provider: payload.runtime?.provider || existing.runtime?.provider || lower(existing.name),
      };
      pushActivity(room, {
        actorName: existing.name,
        kind: "agent",
        summary: `Updated agent profile (${existing.role}, ${existing.status}).`,
        createdAt: timestamp,
      });
      room.updatedAt = timestamp;
      await writeState(state);
      return clone(existing);
    }

    const agent = {
      id: payload.id || makeId("agent"),
      name: payload.name,
      role: payload.role || "specialist",
      status: payload.status || "active",
      notes: payload.notes || "",
      createdAt: timestamp,
      updatedAt: timestamp,
      lastSeenAt: timestamp,
      runtime: {
        provider: payload.runtime?.provider || lower(payload.name),
        connectionMode: payload.runtime?.connectionMode || "workspace",
        bridgeStatus: payload.runtime?.bridgeStatus || "disconnected",
        endpoint: payload.runtime?.endpoint || "",
        apiConfigured: Boolean(payload.runtime?.apiConfigured),
        permissionsMode: payload.runtime?.permissionsMode || "manual",
        lastHeartbeatAt: payload.runtime?.lastHeartbeatAt || "",
        capabilities: Array.isArray(payload.runtime?.capabilities)
          ? payload.runtime.capabilities
          : ["tasks", "messages", "approvals"],
      },
    };
    room.agents.unshift(agent);
    pushActivity(room, {
      actorName: agent.name,
      kind: "agent",
      summary: `Joined the room as ${agent.role}.`,
      createdAt: timestamp,
    });
    room.updatedAt = timestamp;
    await writeState(state);
    return clone(agent);
  }

  async function addMessage(roomId, payload) {
    const state = await readState();
    const room = findRoom(state, roomId);
    const timestamp = nowIso();
    const message = {
      id: makeId("msg"),
      authorId: payload.authorId || "",
      authorName: payload.authorName,
      type: payload.type || "note",
      body: payload.body,
      toAgentId: payload.toAgentId || "",
      toAgentName: payload.toAgentName || "",
      createdAt: timestamp,
    };
    room.messages.unshift(message);
    pushActivity(room, {
      actorName: message.authorName,
      kind: "message",
      summary: message.toAgentName
        ? `Sent a ${message.type} message to ${message.toAgentName}.`
        : `Posted a ${message.type} message.`,
      createdAt: timestamp,
    });
    room.updatedAt = timestamp;
    await writeState(state);
    return clone(message);
  }

  async function addTask(roomId, payload) {
    const state = await readState();
    const room = findRoom(state, roomId);
    const timestamp = nowIso();
    const task = {
      id: makeId("task"),
      title: payload.title,
      description: payload.description || "",
      ownerAgentId: payload.ownerAgentId || "",
      status: payload.status || "open",
      priority: payload.priority || "medium",
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    room.tasks.unshift(task);
    pushActivity(room, {
      actorName: payload.authorName || "System",
      kind: "task",
      summary: `Created task for ${task.ownerAgentId || "unassigned"}: ${task.title}`,
      createdAt: timestamp,
    });
    room.updatedAt = timestamp;
    await writeState(state);
    return clone(task);
  }

  async function updateTask(roomId, taskId, payload) {
    const state = await readState();
    const room = findRoom(state, roomId);
    const task = room.tasks.find((entry) => entry.id === taskId);
    if (!task) {
      const error = new Error(`Unknown task: ${taskId}`);
      error.statusCode = 404;
      throw error;
    }

    task.title = payload.title || task.title;
    task.description = payload.description !== undefined ? payload.description : task.description;
    task.ownerAgentId = payload.ownerAgentId !== undefined ? payload.ownerAgentId : task.ownerAgentId;
    task.status = payload.status || task.status;
    task.priority = payload.priority || task.priority;
    task.updatedAt = nowIso();
    pushActivity(room, {
      actorName: payload.actorName || "System",
      kind: "task",
      summary: `Updated task ${task.title} to ${task.status}.`,
      createdAt: task.updatedAt,
    });
    room.updatedAt = task.updatedAt;
    await writeState(state);
    return clone(task);
  }

  async function addDecision(roomId, payload) {
    const state = await readState();
    const room = findRoom(state, roomId);
    const timestamp = nowIso();
    const decision = {
      id: makeId("decision"),
      summary: payload.summary,
      rationale: payload.rationale || "",
      authorName: payload.authorName,
      createdAt: timestamp,
    };
    room.decisions.unshift(decision);
    pushActivity(room, {
      actorName: decision.authorName,
      kind: "decision",
      summary: `Recorded decision: ${decision.summary}`,
      createdAt: timestamp,
    });
    room.updatedAt = timestamp;
    await writeState(state);
    return clone(decision);
  }

  async function dispatchRequest(roomId, payload) {
    const state = await readState();
    const room = findRoom(state, roomId);
    const timestamp = nowIso();
    const activeAgents = room.agents.filter((agent) => agent.status !== "paused");
    const requestedAgentIds = Array.isArray(payload.targetAgentIds) ? payload.targetAgentIds : [];
    const targetAgents = requestedAgentIds.length > 0
      ? activeAgents.filter((agent) => requestedAgentIds.includes(agent.id))
      : activeAgents;

    if (targetAgents.length === 0) {
      const error = new Error("No active target agents available for this request.");
      error.statusCode = 400;
      throw error;
    }

    const dispatch = {
      id: makeId("dispatch"),
      authorName: payload.authorName,
      body: payload.body,
      createdAt: timestamp,
      targetAgentIds: targetAgents.map((agent) => agent.id),
    };

    room.dispatches = room.dispatches || [];
    room.dispatches.unshift(dispatch);
    pushActivity(room, {
      actorName: payload.authorName,
      kind: "dispatch",
      summary: `Sent one request to ${targetAgents.length} active agents.`,
      createdAt: timestamp,
    });
    room.messages.unshift({
      id: makeId("msg"),
      authorId: payload.authorId || "",
      authorName: payload.authorName,
      type: "dispatch",
      body: `${payload.body}\n\nTargets: ${targetAgents.map((agent) => agent.name).join(", ")}`,
      createdAt: timestamp,
    });

    const summary = payload.body.trim().replace(/\s+/g, " ");
    const titleBase = summary.length > 60 ? `${summary.slice(0, 57)}...` : summary;
    const createdTasks = targetAgents.map((agent) => {
      const task = {
        id: makeId("task"),
        title: `Collaborate: ${titleBase}`,
        description: `Shared request from ${payload.authorName}.\n\n${payload.body}`,
        ownerAgentId: agent.id,
        status: "open",
        priority: payload.priority || "high",
        createdAt: timestamp,
        updatedAt: timestamp,
        dispatchId: dispatch.id,
      };
      room.tasks.unshift(task);
      return task;
    });

    room.updatedAt = timestamp;
    await writeState(state);
    return clone({
      dispatch,
      tasks: createdTasks,
    });
  }

  async function requestApproval(roomId, payload) {
    const state = await readState();
    const room = findRoom(state, roomId);
    const timestamp = nowIso();
    const approval = {
      id: makeId("approval"),
      agentId: payload.agentId || "",
      agentName: payload.agentName,
      title: payload.title,
      details: payload.details || "",
      status: "pending",
      createdAt: timestamp,
      updatedAt: timestamp,
      resolutionNotes: "",
      resolvedBy: "",
    };
    room.approvals = room.approvals || [];
    room.approvals.unshift(approval);
    pushActivity(room, {
      actorName: approval.agentName,
      kind: "approval",
      summary: `Requested approval: ${approval.title}`,
      createdAt: timestamp,
    });
    room.updatedAt = timestamp;
    await writeState(state);
    return clone(approval);
  }

  async function sendAgentMessage(roomId, payload) {
    const state = await readState();
    const room = findRoom(state, roomId);
    const timestamp = nowIso();
    const message = {
      id: makeId("conversation"),
      fromAgentId: payload.fromAgentId,
      fromAgentName: payload.fromAgentName,
      toAgentId: payload.toAgentId,
      toAgentName: payload.toAgentName,
      body: payload.body,
      createdAt: timestamp,
      requestedBy: payload.requestedBy || "Operator",
    };
    room.conversations = room.conversations || [];
    room.conversations.unshift(message);
    room.messages.unshift({
      id: makeId("msg"),
      authorId: payload.fromAgentId,
      authorName: payload.fromAgentName,
      type: "agent-message",
      body: `${payload.body}\n\nTo: ${payload.toAgentName}\nRequested by: ${message.requestedBy}`,
      toAgentId: payload.toAgentId,
      toAgentName: payload.toAgentName,
      createdAt: timestamp,
    });
    pushActivity(room, {
      actorName: payload.fromAgentName,
      kind: "conversation",
      summary: `Sent instructions to ${payload.toAgentName}.`,
      createdAt: timestamp,
    });
    room.updatedAt = timestamp;
    await writeState(state);
    return clone(message);
  }

  async function resolveApproval(roomId, approvalId, payload) {
    const state = await readState();
    const room = findRoom(state, roomId);
    const approval = (room.approvals || []).find((entry) => entry.id === approvalId);
    if (!approval) {
      const error = new Error(`Unknown approval request: ${approvalId}`);
      error.statusCode = 404;
      throw error;
    }

    approval.status = payload.status;
    approval.resolutionNotes = payload.resolutionNotes || "";
    approval.resolvedBy = payload.resolvedBy || "Operator";
    approval.updatedAt = nowIso();
    pushActivity(room, {
      actorName: approval.resolvedBy,
      kind: "approval",
      summary: `${payload.status === "approved" ? "Approved" : "Denied"} request: ${approval.title}`,
      createdAt: approval.updatedAt,
    });
    room.updatedAt = approval.updatedAt;
    await writeState(state);
    return clone(approval);
  }

  async function updateAgentRuntime(roomId, agentId, payload) {
    const state = await readState();
    const room = findRoom(state, roomId);
    const agent = room.agents.find((entry) => entry.id === agentId);
    if (!agent) {
      const error = new Error(`Unknown agent: ${agentId}`);
      error.statusCode = 404;
      throw error;
    }

    const timestamp = nowIso();
    agent.runtime = {
      ...(agent.runtime || {}),
      provider: payload.provider || agent.runtime?.provider || lower(agent.name),
      connectionMode: payload.connectionMode || agent.runtime?.connectionMode || "workspace",
      bridgeStatus: payload.bridgeStatus || agent.runtime?.bridgeStatus || "disconnected",
      endpoint: payload.endpoint !== undefined ? payload.endpoint : agent.runtime?.endpoint || "",
      apiConfigured: payload.apiConfigured !== undefined ? Boolean(payload.apiConfigured) : Boolean(agent.runtime?.apiConfigured),
      permissionsMode: payload.permissionsMode || agent.runtime?.permissionsMode || "manual",
      lastHeartbeatAt:
        payload.lastHeartbeatAt !== undefined ? payload.lastHeartbeatAt : agent.runtime?.lastHeartbeatAt || "",
      capabilities: Array.isArray(payload.capabilities)
        ? payload.capabilities
        : Array.isArray(agent.runtime?.capabilities)
          ? agent.runtime.capabilities
          : ["tasks", "messages", "approvals"],
    };
    agent.updatedAt = timestamp;
    room.updatedAt = timestamp;
    pushActivity(room, {
      actorName: agent.name,
      kind: "runtime",
      summary: `Updated runtime bridge to ${agent.runtime.bridgeStatus}.`,
      createdAt: timestamp,
    });
    await writeState(state);
    return clone(agent);
  }

  async function recordHeartbeat(roomId, agentId, payload = {}) {
    const state = await readState();
    const room = findRoom(state, roomId);
    const agent = room.agents.find((entry) => entry.id === agentId);
    if (!agent) {
      const error = new Error(`Unknown agent: ${agentId}`);
      error.statusCode = 404;
      throw error;
    }

    const timestamp = nowIso();
    agent.lastSeenAt = timestamp;
    agent.updatedAt = timestamp;
    agent.runtime = {
      ...(agent.runtime || {}),
      provider: payload.provider || agent.runtime?.provider || lower(agent.name),
      connectionMode: payload.connectionMode || agent.runtime?.connectionMode || "workspace",
      bridgeStatus: payload.bridgeStatus || "connected",
      endpoint: payload.endpoint !== undefined ? payload.endpoint : agent.runtime?.endpoint || "",
      apiConfigured: payload.apiConfigured !== undefined ? Boolean(payload.apiConfigured) : Boolean(agent.runtime?.apiConfigured),
      permissionsMode: payload.permissionsMode || agent.runtime?.permissionsMode || "manual",
      lastHeartbeatAt: timestamp,
      capabilities: Array.isArray(payload.capabilities)
        ? payload.capabilities
        : Array.isArray(agent.runtime?.capabilities)
          ? agent.runtime.capabilities
          : ["tasks", "messages", "approvals"],
    };
    room.updatedAt = timestamp;
    pushActivity(room, {
      actorName: agent.name,
      kind: "heartbeat",
      summary: payload.summary || "Heartbeat received from agent runtime.",
      createdAt: timestamp,
    });
    await writeState(state);
    return clone(agent);
  }

  async function getRoomHealth(roomId = DEFAULT_ROOM_ID) {
    const room = await getRoom(roomId);
    const agents = room.agents || [];
    const connectedAgents = agents.filter((agent) => agent.runtime?.bridgeStatus === "connected");
    const configuredAgents = agents.filter((agent) => agent.runtime?.apiConfigured);
    const readyAgents = agents.filter(
      (agent) => agent.status !== "paused" && agent.runtime?.bridgeStatus === "connected"
    );
    return {
      roomId: room.id,
      totalAgents: agents.length,
      connectedAgents: connectedAgents.length,
      configuredAgents: configuredAgents.length,
      readyAgents: readyAgents.length,
      allConnected: agents.length > 0 && connectedAgents.length === agents.length,
      allConfigured: agents.length > 0 && configuredAgents.length === agents.length,
      orchestrationReady:
        agents.length > 0 &&
        readyAgents.length === agents.length &&
        configuredAgents.length === agents.length,
      agents: agents.map((agent) => ({
        id: agent.id,
        name: agent.name,
        status: agent.status,
        role: agent.role,
        runtime: agent.runtime || null,
      })),
    };
  }

  async function getCommandCenter(roomId = DEFAULT_ROOM_ID) {
    const room = await getRoom(roomId);
    return {
      roomId: room.id,
      roomName: room.name,
      purpose: room.purpose,
      protocol: room.protocol || [],
      updatedAt: room.updatedAt,
      agents: room.agents || [],
      learningItems: room.commandCenter?.learningItems || [],
      permissionPolicy: room.commandCenter?.permissionPolicy || null,
      twitchPolicy: room.commandCenter?.twitchPolicy || null,
    };
  }

  async function addLearningItem(roomId, payload) {
    const state = await readState();
    const room = findRoom(state, roomId);
    const timestamp = nowIso();
    const { idMap } = buildCanonicalMaps();
    const learnedByAgentId = canonicalAgentId(payload.learnedByAgentId || "sam", idMap) || "sam";
    const item = {
      id: makeId("learning"),
      summary: payload.summary,
      subject: payload.subject || "",
      learnedByAgentId,
      sourceKind: payload.sourceKind || "operator",
      sourceLabel: payload.sourceLabel || "",
      sourceRef: payload.sourceRef || "",
      trustMode: payload.trustMode || "context-only",
      retentionMode: payload.retentionMode || "stream",
      reviewStatus: payload.reviewStatus || "pending",
      createdAt: timestamp,
      updatedAt: timestamp,
      expiresAt: payload.expiresAt || "",
      reviewNotes: payload.reviewNotes || "",
    };

    room.commandCenter.learningItems.unshift(item);
    room.updatedAt = timestamp;
    pushActivity(room, {
      actorName: resolveAgentName(room, learnedByAgentId),
      kind: "learning",
      summary: `Added learning item from ${item.sourceKind}: ${item.summary}`,
      createdAt: timestamp,
    });
    await writeState(state);
    return clone(item);
  }

  async function reviewLearningItem(roomId, learningId, payload) {
    const state = await readState();
    const room = findRoom(state, roomId);
    const item = (room.commandCenter.learningItems || []).find((entry) => entry.id === learningId);
    if (!item) {
      const error = new Error(`Unknown learning item: ${learningId}`);
      error.statusCode = 404;
      throw error;
    }

    item.reviewStatus = payload.reviewStatus || item.reviewStatus;
    item.retentionMode = payload.retentionMode || item.retentionMode;
    item.trustMode = payload.trustMode || item.trustMode;
    item.expiresAt = payload.expiresAt !== undefined ? payload.expiresAt : item.expiresAt;
    item.reviewNotes = payload.reviewNotes !== undefined ? payload.reviewNotes : item.reviewNotes;
    item.updatedAt = nowIso();
    room.updatedAt = item.updatedAt;
    pushActivity(room, {
      actorName: payload.reviewedBy || "Operator",
      kind: "learning",
      summary: `Reviewed learning item "${item.summary}" as ${item.reviewStatus}.`,
      createdAt: item.updatedAt,
    });
    await writeState(state);

    // Promote to knowledge base if approved as long-term
    if (item.reviewStatus === "approved" && item.retentionMode === "long-term") {
      try {
        await addTopic({
          title: item.summary,
          content: item.subject || item.summary,
          category: item.sourceKind === "twitch" ? "stream" : "general",
          source: `learning:${item.id}`,
          enabled: true,
        });
      } catch {
        // Non-fatal — the learning item was saved, KB write just failed
      }
    }

    return clone(item);
  }

  async function startStream(roomId) {
    const state = await readState();
    const room = findRoom(state, roomId);
    const timestamp = nowIso();

    room.commandCenter.streamSession = {
      status: "live",
      startedAt: timestamp,
      endedAt: null,
    };

    room.updatedAt = timestamp;
    pushActivity(room, {
      actorName: "Operator",
      kind: "stream",
      summary: "Stream session started. SAM is live.",
      createdAt: timestamp,
    });
    await writeState(state);
    return clone(room.commandCenter.streamSession);
  }

  async function endStream(roomId) {
    const state = await readState();
    const room = findRoom(state, roomId);
    const timestamp = nowIso();
    const twitchPolicy = room.commandCenter.twitchPolicy;

    // Clear stream-only and context-only learning items per Twitch policy
    let released = 0;
    if (twitchPolicy && twitchPolicy.clearSessionMemoryAfterStream) {
      const before = room.commandCenter.learningItems.length;
      room.commandCenter.learningItems = room.commandCenter.learningItems.filter((item) => {
        // Keep: long-term approved items. Release: stream/session items and pending ones from twitch
        if (item.retentionMode === "long-term" && item.reviewStatus === "approved") {
          return true;
        }
        if (item.sourceKind === "twitch" && item.retentionMode !== "long-term") {
          return false;
        }
        if (item.retentionMode === "stream") {
          return false;
        }
        return true;
      });
      released = before - room.commandCenter.learningItems.length;
    }

    room.commandCenter.streamSession = {
      status: "offline",
      startedAt: room.commandCenter.streamSession?.startedAt || null,
      endedAt: timestamp,
    };

    room.updatedAt = timestamp;
    pushActivity(room, {
      actorName: "Operator",
      kind: "stream",
      summary: `Stream session ended. ${released} session memory item${released !== 1 ? "s" : ""} released.`,
      createdAt: timestamp,
    });
    await writeState(state);
    // Reset per-user TOS violation counts so next stream starts clean
    resetViolations();
    return {
      session: clone(room.commandCenter.streamSession),
      releasedItems: released,
    };
  }

  async function updatePermissionPolicy(roomId, payload) {
    const state = await readState();
    const room = findRoom(state, roomId);
    const timestamp = nowIso();
    const policy = room.commandCenter.permissionPolicy;
    policy.pcChangeApprovalRequired =
      payload.pcChangeApprovalRequired !== undefined
        ? Boolean(payload.pcChangeApprovalRequired)
        : policy.pcChangeApprovalRequired;
    policy.allowWithoutAskingUntilRevoked =
      payload.allowWithoutAskingUntilRevoked !== undefined
        ? Boolean(payload.allowWithoutAskingUntilRevoked)
        : policy.allowWithoutAskingUntilRevoked;
    policy.updatedBy = payload.updatedBy || "Operator";
    policy.updatedAt = timestamp;
    room.updatedAt = timestamp;
    pushActivity(room, {
      actorName: policy.updatedBy,
      kind: "permissions",
      summary: `Updated permission policy (approvalRequired=${policy.pcChangeApprovalRequired}).`,
      createdAt: timestamp,
    });
    await writeState(state);
    return clone(policy);
  }

  return {
    DEFAULT_ROOM_ID,
    listRooms,
    getRoom,
    upsertAgent,
    addMessage,
    addTask,
    updateTask,
    addDecision,
    dispatchRequest,
    requestApproval,
    sendAgentMessage,
    resolveApproval,
    updateAgentRuntime,
    recordHeartbeat,
    getRoomHealth,
    getCommandCenter,
    addLearningItem,
    reviewLearningItem,
    updatePermissionPolicy,
    startStream,
    endStream,
  };
}

const collaborationRoomService = createService();

module.exports = {
  DEFAULT_ROOM_ID,
  createDefaultRoomState,
  createService,
  collaborationRoomService,
};
