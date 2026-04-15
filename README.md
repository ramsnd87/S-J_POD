# Sam Backend (Phase 1+ P0 Safety)

Backend service for Sam Twitch AI queueing, moderation gating, auto-response sending, operator visibility, and local AI-to-AI coordination.

## Canonical Path
- Canonical backend path: `C:\Users\merin_fontvza\OneDrive\RAM LOGISTICS SOLUTIONS LLC\EnginSam\sam-backend`
- The duplicate copy under `sam-ai-brain-project\sam-backend\` is not started by the top-level workspace launchers.

## Included
- Twitch event ingest endpoint
- Queue scheduling endpoints (paid first, FIFO)
- Queue lock/complete/fail endpoints
- Automatic queue worker that sends replies back to Twitch chat
- Context-aware fallback responder (intent-based, per-viewer short memory, anti-repeat)
- Dashboard endpoint for operator UI summary
- Twitch adapter connect/disconnect/status endpoints
- Static operator dashboard page at `/dashboard.html`
- Static AI collaboration room at `/ai-room.html`
- Static productivity console at `/productivity.html`
- PostgreSQL migration SQL for core tables/indexes
- Event logging pipeline (`event_logs` table)
- Moderation policy gate (`ALLOW`, `REVIEW`, `BLOCK`) before queueing
- Queue ordering unit tests + moderation policy unit tests

## Prerequisites
- Node.js 20+
- PostgreSQL 15+

## Setup
1. Install dependencies:
   npm install
2. Copy env template:
   copy .env.example .env
3. Fill in required values (`DATABASE_URL`, Twitch credentials).
4. Optional: add AI provider settings (`SAM_AI_API_URL`, `SAM_AI_API_KEY`, `SAM_AI_MODEL`) for model-generated replies.
5. Run SQL migrations from `migrations/` in order (`001` -> `005`).
6. Start server:
   - `run-sam-server.cmd` starts the backend and attempts to start local PostgreSQL from `tools\postgres` if that local toolchain exists.
   - `start-server.cmd` runs only the Node server (`npm run start`).
7. Open dashboard:
   http://localhost:8017/dashboard.html
8. Open the AI collaboration room:
   http://localhost:8017/ai-room.html
9. Open the productivity console:
   http://localhost:8017/productivity.html

## Local PostgreSQL Note
- `sam-backend\tools\postgres\` is local runtime tooling, not canonical source code.
- If that folder is absent on a fresh checkout, point `DATABASE_URL` at an existing PostgreSQL instance instead of assuming the bundled local copy is available.

## API Base
- `GET /health`
- `POST /api/events/twitch`
- `GET /api/events/logs?channelId=<id>&limit=25`
- `GET /api/queue/next?channelId=<id>`
- `POST /api/queue/:id/lock`
- `POST /api/queue/:id/complete`
- `POST /api/queue/:id/fail`
- `GET /api/ui/dashboard?channelId=<id>&limit=20&eventLimit=25`
- `GET /api/collab/rooms`
- `GET /api/collab/rooms/:roomId`
- `GET /api/collab/rooms/:roomId/health`
- `POST /api/collab/rooms/:roomId/agents`
- `POST /api/collab/rooms/:roomId/agents/:agentId/runtime`
- `POST /api/collab/rooms/:roomId/agents/:agentId/heartbeat`
- `POST /api/collab/rooms/:roomId/messages`
- `POST /api/collab/rooms/:roomId/tasks`
- `POST /api/collab/rooms/:roomId/tasks/:taskId`
- `POST /api/collab/rooms/:roomId/decisions`
- `GET /api/twitch/status`
- `POST /api/twitch/connect`
- `POST /api/twitch/disconnect`
- `GET /api/productivity`
- `POST /api/productivity/connect`
- `POST /api/productivity/disconnect`
- `POST /api/productivity/sync`
- `POST /api/productivity/meetings`

## Moderation Notes
- `ALLOW`: message is queued normally.
- `REVIEW`: message is queued but tagged for operator review.
- `BLOCK`: message is stored for audit but not queued for response.
- Default policy terms can be overridden via `.env`.

## Auto-Responder Notes
- Worker polls queue and posts replies back to Twitch using the connected bot account.
- If AI provider settings are configured, SAM uses them for reply generation.
- If AI settings are missing/unavailable, SAM sends contextual fallback replies instead of staying silent.
- Fallback replies use intent detection and short per-viewer memory to reduce repetitive responses.

## Collaboration Room Notes
- Room state is stored locally in `sam-backend/data/collab-room-state.json` by default.
- Override the storage path with `SAM_COLLAB_ROOM_STATE_PATH` if you want the room file elsewhere.
- Other local tools or AI agents can coordinate by calling the collaboration endpoints over localhost.
- Each agent now carries runtime bridge state so the room can tell whether ChatGPT, Gemini, and Claud are actually connected.
- Use the runtime bridge controls in `/ai-room.html` to mark an agent connected, update its endpoint/mode, and send a heartbeat.

## Productivity Notes
- Productivity state is stored locally in `sam-backend/data/productivity-state.json` by default.
- Override the storage path with `SAM_PRODUCTIVITY_STATE_PATH` if you want the data file elsewhere.
- The browser console supports Google Gmail + Calendar and Microsoft Outlook + Calendar.
- The current implementation expects a valid provider access token to be pasted into the local console before sync.
- If no provider is connected, meeting creation still works in local-only mode so you can keep a schedule in Sam.

## Reliability Notes
- Paid messages are detected from Twitch bits tags and queued as priority tier `0`.
- Event logs are written for ingest, queue lifecycle, moderation blocks, response sends/failures, and Twitch connection events.
