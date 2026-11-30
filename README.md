# CollabSpace

> **Real-time team collaboration workspace** built with Node.js, Express, MongoDB, Redis, Socket.IO, and EJS — featuring team channels, 1-on-1 direct messages, Kanban task boards, scheduled event reminders, a unified Inbox, profile avatars, and enforced privacy controls.

[![Node.js](https://img.shields.io/badge/Node.js-18+-green.svg)](https://nodejs.org/)
[![MongoDB](https://img.shields.io/badge/MongoDB-4.4+-green.svg)](https://mongodb.com/)
[![Redis](https://img.shields.io/badge/Redis-6.0+-red.svg)](https://redis.io/)
[![Socket.IO](https://img.shields.io/badge/Socket.IO-4.7+-blue.svg)](https://socket.io/)
[![HTTPS](https://img.shields.io/badge/HTTPS-SSL%20Ready-green.svg)](#sslhttps-configuration)
[![Stripe](https://img.shields.io/badge/Stripe-Payments-blueviolet.svg)](https://stripe.com/)

## Table of Contents

- [Overview](#overview)
- [Key Features](#key-features)
- [Architecture](#architecture)
- [Database Models](#database-models)
- [API Overview](#api-overview)
- [Quick Start](#quick-start)
- [Environment Configuration](#environment-configuration)
- [SSL/HTTPS Configuration](#sslhttps-configuration)
- [Available Scripts](#available-scripts)
- [Security & Privacy Controls](#security--privacy-controls)

---

## Overview

CollabSpace unifies **Organiser** (`/organiser-dashboard`) and **Team Member** (`/member-dashboard`) experiences inside a single real-time workspace powered by shared partials and client modules (`src/public/js/workspace.js` and `src/public/css/workspace.css`).

Both roles share:
- Consistent topbar and sidebar navigation (`workspace-topbar.ejs`, `workspace-nav.ejs`) with quick global search (`Cmd/Ctrl + K`), unread Inbox indicator, and synced user avatar
- Role-aware access controls enforced on the server (Organiser team creation, invites, management; Member collaboration, tasks, chat, DMs)
- Live Socket.IO rooms for team channels (`team-<teamId>`), personal notifications (`user_<userId>`), real-time online counts, typing indicators, and instant direct messages

---

## Key Features

### My Work Dashboard & Scheduling
- **Task Metrics & Time Filters**: Overview of `Todo`, `In progress`, `Review`, and `Done` counts switchable across **All**, **Today**, and **This week**.
- **Upcoming Schedule & Calendar Strip**: Interactive date strip and personal/team event list backed by the `ScheduledEvent` model (`src/models/ScheduledEvent.js`).
- **Automated Reminders (`src/utils/scheduledEventNotifier.js`)**: Exact-time background timers trigger reminder notifications, deliver team-scoped event reminders to team chat automatically, and surface due alerts in the Inbox.
- **Quick Actions**: Create quick tasks, schedule personal or team events/reminders, search across messages/tasks/files (`GET /api/dashboard/search`), and browse recent files.

### Team Chat & 1-on-1 Direct Messages
- **Real-Time Team Channels**: Instant messaging, file & image sharing (`/api/upload` & `/api/files/:filename`), reactions, replies, editing/deletion, typing indicators, and `@username` / `@All` mentions.
- **Detailed Task Activity in Chat**: Task creations, status/column moves, assignments, and field updates post specific change summaries live to the team chat (e.g. `moved the task "Test task" from To Do to In Progress`, `updated the task "Test task" (priority: Medium -> High)`).
- **1-on-1 Direct Messages (`DirectMessage`)**: Private teammate conversations (`GET /api/chat/dm/:userId`, `POST /api/chat/dm`) with message history, read tracking, file attachments, and toast alerts.
- **Live Online & Last-Seen Presence**: Real-time Socket.IO room presence shows `Online` or formatted relative `Last seen ...` timestamps in DM headers, Team **People**, and sidebar tooltips (strictly gated by each user's privacy setting).

### Task Management (Kanban Board & List View)
- **Kanban Board & Drag-and-Drop**: Organize tasks across **To Do**, **In Progress**, **Review**, and **Completed** (`todo`, `in_progress`, `review`, `completed`, `cancelled`), with column drag-and-drop and a **Board / List** view switcher.
- **Filtering & Search**: Filter team tasks by assignee, priority (`Low`, `Medium`, `High`, `Urgent`), due date, and text search.
- **Team People & Directory**: Browse and join public teams, invite or manage members (Organisers), and start direct messages from team member lists.

### Unified Inbox
- Centralized feed (`/api/dashboard/inbox`) combining:
  - **Reminders & Scheduled Events** (with **Open team** and **Dismiss** controls)
  - **Direct Messages** previews
  - **@Mentions** deep-linked back to the message in chat
  - **Team Invitations & Join Requests**
- Tracks `inboxSeenAt` (`POST /api/dashboard/inbox/read`) and dynamically updates the sidebar/topbar unread badge.

### Unified Settings, Avatars & Privacy Enforcement
- **Profile & Avatars**: Edit profile details and upload or remove profile photos (`PUT /api/users/profile/avatar`, `DELETE /api/users/profile/avatar`). Avatar images and fallback initials stay synced across the top-right bar, sidebar footer, and Settings page without reloading.
- **Notification Preferences (`User.settings.notifications`)**:
  - `emailNotifications` — stores user email alert preference
  - `taskDeadlineReminders` — controls reminder alerts in Inbox
  - `teamInvitationAlerts` — controls incoming team invitation alerts and unread counts in Inbox
- **Privacy Preferences (`User.settings.privacy`)** — persisted to MongoDB and enforced across API routes and UI:
  - `showOnlineStatus` — excludes the user from team online counters and hides `Online` / `Last seen` presence when off
  - `allowDirectMessages` — blocks sending and receiving DMs (`403` in `POST /api/chat/dm`), disables DM composer controls, suppresses DM Inbox alerts, and hides `Message` buttons in Team People when off
  - `profileVisibility` — hides user profile lookups (`403` on `GET /api/users/:id` for other users) and masks username/avatar as private in team/chat payloads when off

### Freemium & Billing
- **Free & Pro Plans**: Organisers start on the Free tier (up to 3 active teams) with optional Pro upgrades (`$59/month`) powered by Stripe (`src/routes/payments.js`).

---

## Architecture

### Directory Layout

```text
src/
├── app.js                     # Express app, HTTP/HTTPS startup, Socket.IO server
├── config/                    # Database, Redis, plans, and auth configuration
├── middleware/                # Session/JWT auth, caching, error handling, logging, rate limiting
├── models/
│   ├── User.js                # User profile, avatar, inboxSeenAt, lastSeen, settings (notifications/privacy)
│   ├── Team.js                # Teams, members, admin, join requests, invitations
│   ├── Task.js                # Kanban statuses, priorities, assignees, history, comments
│   ├── Message.js             # Team chat messages, mentions, files, task_update system messages
│   ├── DirectMessage.js       # 1-on-1 DM threads between teammates
│   ├── ScheduledEvent.js      # Personal and team scheduled events/reminders
│   └── TeamInvitation.js      # Team invite and join-request workflow
├── routes/
│   ├── auth.js                # Register, login, logout, password management
│   ├── users.js               # Profile CRUD, avatar upload/delete, preferences update
│   ├── teams.js               # Team CRUD, membership, invites, join requests
│   ├── tasks.js               # Task CRUD, status/assignment updates + chat activity emitters
│   ├── chat.js                # Team conversations/messages & 1-on-1 DM endpoints
│   ├── dashboard.js           # My Work, search, recent files, scheduled events, Inbox, stats
│   ├── member-api-simple.js   # Member dashboard & profile API routes
│   ├── upload.js              # Multer file upload (/api/upload) & inline/download serving (/api/files/:filename)
│   └── payments.js            # Stripe checkout & plan management
├── utils/
│   ├── dashboardSummary.js    # Real-time organiser summary aggregation
│   ├── redisUtils.js          # Redis presence, caching, rate limiting helpers
│   └── scheduledEventNotifier.js # Due-event scheduling and team chat reminder delivery
├── views/
│   ├── dashboard/             # organiser.ejs, member.ejs, settings.ejs, billing, etc.
│   ├── partials/              # workspace-nav, workspace-topbar, workspace-chat, my-work, workspace-dialogs, etc.
│   ├── auth/                  # Login, register, verification views
│   └── pages/                 # Landing, enterprise, pricing, privacy, terms pages
└── public/
    ├── css/workspace.css      # Unified workspace styles (layout, Kanban, chat, settings, responsive)
    └── js/workspace.js        # Shared SPA-like workspace navigation, DMs, Kanban, search, avatars, settings
```

### Real-Time Socket.IO Events

| Event / Room | Direction | Purpose |
| --- | --- | --- |
| `registerOrganiser` / `registerMember` | Client → Server | Joins personal room `user_<userId>` and tracks presence |
| `join team` / `leave team` | Client → Server | Joins/leaves `team-<teamId>` and broadcasts `onlineCountUpdate` |
| `new message` | Server → Team Room | Delivers chat messages, files, reminders, and specific task updates |
| `new dm` | Server → User Room | Delivers real-time 1-on-1 DMs when `allowDirectMessages` permits |
| `typing` / `stop typing` / `dm typing` | Bidirectional | Live typing indicators in team chat and DMs |
| `onlineCountUpdate` | Server → Team Room | Updates active online count excluding hidden-presence users |

---

## Database Models

- **User (`User.js`)**: `username`, `email`, `password`, `firstName`, `lastName`, `role` (`Organiser` | `Team Member`), `avatar`, `bio`, `plan`, `isPro`, `lastSeen`, `inboxSeenAt`, `settings.notifications`, `settings.privacy`.
- **Team (`Team.js`)**: `name`, `description`, `admin`, `members`, `invitedUsers`, `joinRequests`, `lastActivity`, `lastMessage`.
- **Task (`Task.js`)**: `title`, `description`, `status` (`todo` | `in_progress` | `review` | `completed` | `cancelled`), `priority` (`low` | `medium` | `high` | `urgent`), `category`, `dueDate`, `team`, `createdBy`, `assignedTo`, `estimatedHours`.
- **Message (`Message.js`)**: `team`, `sender`, `content`, `messageType` (`text` | `file` | `image` | `voice` | `system` | `task_update`), `attachments`, `reactions`, `replyTo`, `metadata`.
- **DirectMessage (`DirectMessage.js`)**: `conversationKey`, `participants`, `sender`, `recipient`, `content`, `messageType`, `fileName`, `fileUrl`, `readAt`.
- **ScheduledEvent (`ScheduledEvent.js`)**: `user`, `team`, `title`, `notes`, `mode`, `scheduledFor`, `chatNotifiedAt`, `dismissedBy`.

---

## API Overview

| Domain | Endpoints |
| --- | --- |
| **Auth** | `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout` |
| **Profile & Settings** | `GET/PUT /api/users/profile/me`, `PUT/DELETE /api/users/profile/avatar`, `PUT /api/users/profile/preferences`, `GET/PUT /api/member/profile` |
| **Workspace & Inbox** | `GET /api/dashboard/my-work`, `GET /api/dashboard/search`, `GET /api/dashboard/files`, `GET/POST /api/dashboard/events`, `DELETE /api/dashboard/events/:id`, `GET /api/dashboard/inbox`, `POST /api/dashboard/inbox/read` |
| **Teams** | `GET/POST /api/teams`, `GET/PUT/DELETE /api/teams/:id`, member & invitation routes |
| **Tasks** | `GET/POST /api/tasks`, `PUT/DELETE /api/tasks/:id`, `POST /api/tasks/:id/assign`, `POST /api/tasks/:id/status` |
| **Chat & DMs** | `GET /api/chat/conversations`, `GET /api/chat/messages/:conversationId`, `POST /api/chat/messages`, `GET /api/chat/dm/:userId`, `POST /api/chat/dm` |
| **Files** | `POST /api/upload`, `GET /api/files/:filename` |

---

## Quick Start

### Prerequisites
- **Node.js** 18+
- **MongoDB** 4.4+ (local or Atlas)
- **Redis** 6.0+ (optional fallback if configured, used for sessions & caching)

### Installation

```bash
# Clone the repository
git clone https://github.com/anshul-chauhan2004/collabspace.git
cd collabspace

# Install dependencies
npm install

# Configure environment variables
cp .env.example .env
# Edit .env with your MongoDB URI, Redis config, secrets, and optional Stripe keys

# Start in development mode
npm run dev
# Open http://localhost:3000
```

Or run in standard Node mode:

```bash
npm start
```

---

## Environment Configuration

```env
# Server
PORT=3000
HTTP_PORT=3000
HTTPS_PORT=3443
NODE_ENV=development
USE_HTTPS=false
FORCE_HTTPS=false
APP_URL=http://localhost:3000

# MongoDB
MONGODB_URI=mongodb://localhost:27017/collabspace

# Redis
REDIS_HOST=localhost
REDIS_PORT=6379

# Authentication
JWT_SECRET=your-super-secret-jwt-key
SESSION_SECRET=your-session-secret-key

# Stripe (Optional)
STRIPE_SECRET_KEY=sk_test_...
STRIPE_PUBLISHABLE_KEY=pk_test_...
STRIPE_CURRENCY=usd
STRIPE_PRO_UNIT_AMOUNT=5900
```

---

## SSL/HTTPS Configuration

```bash
# Generate self-signed development certificates
npm run ssl:generate

# Check certificate status
npm run ssl:status

# Run HTTPS development server (https://localhost:3443)
npm run dev:https

# Force HTTP -> HTTPS redirect in dev
npm run dev:ssl

# Test HTTP/HTTPS modes
npm run test:ssl both
```

---

## Available Scripts

| Command | Description |
| --- | --- |
| `npm start` | Start production server (`node src/app.js`) |
| `npm run dev` | Start HTTP dev server with `nodemon` |
| `npm run dev:https` | Start HTTPS dev server (`USE_HTTPS=true`) |
| `npm run build` | Build CSS/production assets (`scripts/build.js`) |
| `npm run prod` | Build assets and start via `pm2` |
| `npm run ssl:generate` | Generate local SSL certificates |
| `npm run ssl:status` | Inspect SSL certificate status |
| `npm test` | Run Jest unit/API test suite |
| `npm run test:integration` | Run Puppeteer integration tests |
| `npm run status-check` | Run repository status checks (`./scripts/status-checks.sh`) |

---

## Security & Privacy Controls

- **Session & JWT Authentication**: Protected web routes (`authenticateWeb`) and API endpoints (`requireAuth` / `authenticateSession`) backed by Express sessions and bcrypt password hashing.
- **Role-Based Authorization**: Separate permissions enforced server-side for `Organiser` (`requireTeamOrganiser`, team admin actions) and `Team Member`.
- **Input Validation & Rate Limiting**: `express-validator` schemas on user, team, task, and message routes plus `express-rate-limit` protections and Helmet security headers.
- **Enforced User Privacy**: `allowDirectMessages`, `showOnlineStatus`, and `profileVisibility` settings are persisted per user and validated server-side across DM, profile, team directory, and presence endpoints.
