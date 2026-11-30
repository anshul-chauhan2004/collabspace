# CollabSpace Submission Packet

**Submission category:** Copyright  
**Team:** 7 / G21-B  
**Institution:** Chitkara University, Rajpura, Punjab  
**Department:** Computer Science & Engineering (Full Stack Development)  
**Team leader:** Abhinav — 2310991590  
**Submission deadline:** 25 October 2026  

## 1. Copyright form details

### Proposed title

**CollabSpace: An Enterprise-Grade Real-Time Team Collaboration Platform**

### Student members

| Member | Roll number | Address | Email | Mobile |
|---|---:|---|---|---|
| Abhinav (team leader) | 2310991590 | **[TO BE COMPLETED]** | **[TO BE COMPLETED]** | **[TO BE COMPLETED]** |
| Anshul Chauhan | 2310991697 | **[TO BE COMPLETED]** | **[TO BE COMPLETED]** | **[TO BE COMPLETED]** |
| Ishita | 2310991587 | **[TO BE COMPLETED]** | **[TO BE COMPLETED]** | **[TO BE COMPLETED]** |

### Mentor

**Name:** [TO BE COMPLETED]  
**Employee code:** [TO BE COMPLETED]  
**Address, email and mobile:** [TO BE COMPLETED]

### Government-portal uploader

**Name:** [TO BE COMPLETED]  
**Roll number / employee code:** [TO BE COMPLETED]  
**Portal login and password:** Do not place credentials in this document or commit them to the repository. Share them only through the university-approved secure process, if the mentor specifically requires them.

## 2. Copyright abstract

### 2.1 Problem background

Modern teams often depend on separate applications for discussion, task tracking, file exchange, team administration, and subscription management. This fragmentation makes project information difficult to discover, duplicates updates, and weakens coordination between organisers and members. CollabSpace addresses this problem by bringing the essential collaboration workflow into one full-stack web application with shared team context and role-aware access.

### 2.2 Objective

The objective is to develop a secure collaboration platform that combines real-time team communication, Kanban-style task management, file sharing, invitations, dashboard analytics, and subscription billing. The system provides a consistent workspace for organisers and members.

### 2.3 Proposed solution / system overview

CollabSpace is a browser-based team collaboration platform. Users authenticate and work inside teams managed by an organiser. Members can communicate through live channels, exchange messages and files, create or update tasks, and observe progress. Organisers can create teams, manage invitations, configure permissions, assign work, and view activity summaries. HTTP APIs handle persistent operations, while Socket.IO provides live communication and notifications. MongoDB stores users, teams, tasks, messages, and invitations; Redis supports caching, online-user tracking, notification queues, and session storage when available.

### 2.4 Key features and functionality

The system provides registration, JWT authentication, organiser/member roles, team creation, invitations, dashboards, Kanban states, priorities, due dates, live chat, typing and presence events, message reactions, replies, attachments, uploads, activity summaries, rate-limited APIs, and Stripe subscription workflows. Validation and access checks protect team information.

### 2.5 Technology and method

The backend uses Node.js and Express.js. MongoDB is accessed through Mongoose, and Redis supports caching and sessions. EJS provides server-rendered views with Tailwind CSS and browser JavaScript. Socket.IO provides bidirectional events. Helmet, validation, rate limiting, bcrypt-based password handling, Jest, and Supertest support security and verification.

### 2.6 Expected outcomes and benefits

CollabSpace provides one workspace for communication and project coordination, reducing context switching. Shared records make task ownership and progress easier to follow, while real-time events reduce manual refreshes. Role-based controls clarify responsibility and give organisers and members appropriate capabilities. The design also creates a common record of decisions, assignments, and ongoing team activity. The modular route, model, middleware, and configuration structure supports future integrations, mobile clients, cloud storage, observability, and continuous delivery.

### 2.7 Original contribution statement

The original contribution is an integrated, role-aware real-time workflow combining communication, task coordination, file exchange, team administration, analytics, and billing in one extensible platform.

## 3. Research paper

### CollabSpace: A Real-Time Full-Stack Team Collaboration Platform Using Modern Web Technologies

**Abhinav (2310991590), Anshul Chauhan (2310991697), and Ishita (2310991587)**  
Department of Computer Science & Engineering (Full Stack Development), Chitkara University, Punjab, India

### Abstract

Effective collaboration is central to productivity in distributed and hybrid teams, yet many teams coordinate work across disconnected applications for messaging, task management, file sharing, and billing. This fragmentation creates duplicated information and makes it difficult to maintain a shared view of team activity. This paper presents CollabSpace, a full-stack web platform that unifies these workflows in a team-centric workspace. The system was designed to provide real-time communication, Kanban-style task coordination, role-aware team administration, secure file exchange, dashboard summaries, and subscription-based billing. The backend uses Node.js and Express.js, with MongoDB accessed through Mongoose for persistent data and Redis for caching, online-user tracking, notification support, and session storage. Socket.IO provides bidirectional events for team rooms, messages, typing indicators, presence, reactions, and task notifications. Server-rendered EJS views, Tailwind CSS, and browser JavaScript form the presentation layer. JWT authentication, password hashing, route-level authorisation, input validation, rate limiting, Helmet, and controlled file uploads address core security and operational concerns. Stripe integration supports subscription workflows and webhook-driven billing updates. Functional verification was performed with Jest and Supertest tests covering application routes, authentication middleware, Firebase-related authentication behaviour, payments, freemium team features, and dashboard summaries. The resulting application demonstrates how open-source web technologies can be combined into a modular collaboration system rather than a set of isolated utilities. CollabSpace provides a common team context for communication and work tracking, while its separated routes, models, middleware, and configuration modules support future extension. Further evaluation should measure concurrent-user capacity, message latency under controlled load, cache-hit ratios, and deployment cost before production adoption. Future work includes video conferencing, AI-assisted task suggestions, mobile clients, cloud object storage, observability, and automated cloud deployment.

**Keywords:** Real-time collaboration, full-stack web development, Socket.IO, Node.js, task management

### 1. Introduction

Digital teams need a reliable way to exchange information, assign work, monitor progress, and preserve project context. In practice, these activities are frequently distributed across chat applications, issue trackers, cloud drives, spreadsheets, and billing portals. Although each tool may perform its individual function well, the combined workflow can become difficult to manage. Team members may miss updates, duplicate task information, or lack a current view of ownership and deadlines.

CollabSpace was developed to investigate a unified alternative for small and medium-sized teams. The platform treats the team as the primary collaboration boundary. Users, messages, tasks, invitations, files, dashboard summaries, and subscription status are connected through team-aware application routes and data models. The main research and engineering objective was to determine whether a conventional Node.js web stack could deliver a cohesive collaboration experience while retaining clear security and extension boundaries.

The contributions of this work are:

1. A modular full-stack architecture for combining synchronous HTTP operations with real-time team events.
2. A data model connecting users, teams, tasks, messages, and invitations.
3. A role-aware workflow distinguishing organiser responsibilities from member activities.
4. An implementation that includes caching, session handling, validation, rate limiting, file uploads, and subscription webhooks.
5. A testable application structure verified through automated route, middleware, payment, team, and utility tests.

### 2. Related problem

Existing collaboration products commonly specialise in one or two activities. Messaging systems optimise conversation, project-management systems optimise tasks, and payment systems optimise transactions. Integrating these products can introduce duplicated identities, inconsistent permissions, and multiple notification channels. A unified application does not remove all complexity, but it provides a single place to define team membership, access control, and activity context.

The design goal of CollabSpace is not to reproduce every feature of a large enterprise suite. Instead, it focuses on a coherent minimum platform: users join teams, teams communicate, work is represented as tasks, files can be exchanged in context, and paid plans can be administered through the same account workflow. This scope supports an understandable architecture and enables feature-level testing.

### 3. System design and methodology

#### 3.1 Architecture

The system follows a layered web architecture. Browser clients communicate with Express routes over HTTP and with the Socket.IO server over a persistent event channel. Route handlers validate requests, authenticate users, apply team and role checks, and coordinate model operations. Mongoose models represent MongoDB documents. Redis utilities provide cache access, online presence, message caching, rate-limiter support, and notification queues. EJS views render server-side pages, while CSS and browser JavaScript provide interaction and presentation.

The main application modules are:

- **Authentication:** registration, login, token handling, sessions, and password verification.
- **Team management:** creation, membership, organiser permissions, and invitations.
- **Task management:** task creation, assignment, status, priority, due dates, and archival state.
- **Messaging:** team rooms, persistent messages, reactions, replies, attachments, and moderation-related controls.
- **Dashboard:** team and task summaries for organisers and members.
- **File handling:** validated uploads and file references associated with collaboration activity.
- **Billing:** Stripe customers, subscriptions, checkout-related operations, and webhook processing.

#### 3.2 Data model

The core entities are `User`, `Team`, `Task`, `Message`, and `TeamInvitation`. A user may organise or join multiple teams. A team contains members and owns tasks and messages. Tasks retain status, priority, creator, team, due date, and metadata. Messages retain sender, team, content, type, reactions, reply relationships, and optional file attachments. Invitations record the issuing organiser, recipient, token, status, expiry, and acceptance time.

This model preserves team context across features. For example, a task notification can be delivered to a team room, and a message attachment can remain associated with the conversation in which it was shared. References between entities also allow access checks to be applied before returning data.

#### 3.3 Real-time communication

Socket.IO is used for bidirectional events. After authentication, a client can join a team room. The server tracks online users and broadcasts events such as new messages, typing indicators, presence changes, reactions, and task updates. Persistent operations continue to use MongoDB, so the real-time channel complements the durable data layer rather than replacing it. Redis can cache recent messages and support shared state when the application is scaled beyond one process.

#### 3.4 Security controls

The application combines several controls rather than relying on a single mechanism. Passwords are handled using bcrypt-compatible hashing. JWT authentication and session middleware support protected operations. Express Validator checks request fields, while route middleware verifies authentication, organiser privileges, and team membership. Helmet contributes HTTP security headers, and rate limiters restrict general, authentication, and dashboard requests. Upload handling is isolated in dedicated routes. Secrets and service URLs are intended to be supplied through environment configuration instead of source control.

#### 3.5 Billing workflow

Stripe is used for subscription management. The backend can create or associate a customer, initiate a subscription, and process webhook events. Webhook verification is important because billing state must not be trusted solely from a browser redirect. Payment success, failure, and subscription deletion events can update the application’s account state and support user-facing billing information.

### 4. Implementation

The backend is implemented in JavaScript on Node.js 18 or later. Express.js provides middleware and routing. Mongoose supplies schema definitions and database access. EJS renders pages for authentication, dashboards, documentation, legal content, and payment views. Tailwind CSS and project-specific styles provide responsive presentation. Socket.IO supplies the server and client event layer.

The codebase separates configuration files for MongoDB, Redis, JWT, Firebase, and Stripe from route handlers. Middleware modules provide authentication, caching, logging, error handling, and rate limiting. This separation reduces coupling and provides clear locations for environment-specific configuration.

The user workflow begins with account registration or login. An authenticated organiser can create a team and invite members. Team members can access permitted tasks and conversations. A task can move through todo, in-progress, and done states, with priority and due-date information. A message can be persisted and broadcast to other members in the relevant team room. Dashboard utilities aggregate team and task information for overview pages.

### 5. Verification and findings

Functional verification uses Jest and Supertest. The repository contains automated suites for application routes, authentication middleware, Firebase authentication behaviour, payment endpoints, freemium team functionality, and dashboard summary utilities. These tests provide regression protection for request handling, access-control behaviour, payment-related paths, and aggregation logic.

The implementation provides the following verified feature surfaces:

- account and session-related authentication routes;
- team creation and freemium team behaviour;
- organiser and member access boundaries;
- task and dashboard summary operations;
- persistent and real-time messaging routes;
- payment endpoint behaviour;
- validation and middleware behaviour.

The current project documentation describes Redis caching and Socket.IO as performance-oriented components. However, this submission does not claim a specific latency improvement or throughput value without a controlled benchmark. A communication-ready experimental evaluation should record message-delivery latency, API response percentiles, cache-hit ratios, concurrent connections, and error rates under a stated workload.

### 6. Discussion

The primary benefit of the design is shared context. Users, teams, tasks, messages, files, and billing are not treated as unrelated applications. This reduces the number of identity and permission boundaries that a team must understand. The modular design also makes it possible to replace or extend infrastructure components: for example, Redis can be deployed as a managed service, file storage can move to object storage, and the web process can be placed behind a load balancer.

There are also important limitations. A production deployment requires hardened secrets, HTTPS, secure cookie settings, externalised file storage, operational monitoring, backup policies, and a tested multi-instance Socket.IO strategy. Performance claims require benchmark data. Payment functionality requires live webhook configuration and careful treatment of retries and idempotency. Finally, a browser application alone does not address every collaboration scenario, such as video meetings or offline mobile work.

### 7. Conclusion

CollabSpace demonstrates a practical approach to building a unified real-time team collaboration platform with open-source web technologies. Its combination of Express routes, MongoDB persistence, Redis support, Socket.IO events, server-rendered views, security middleware, file handling, and Stripe billing covers a broad collaboration workflow in one application. The project’s modular structure and automated tests provide a foundation for further engineering and evaluation. Future work should focus on measured load testing, production observability, cloud deployment, mobile clients, AI-assisted productivity features, and stronger integration testing across distributed instances.

### References

1. Node.js Documentation. https://nodejs.org/docs/latest/api/
2. Express.js Documentation. https://expressjs.com/
3. MongoDB Documentation. https://www.mongodb.com/docs/
4. Redis Documentation. https://redis.io/docs/
5. Socket.IO Documentation. https://socket.io/docs/v4/
6. Stripe Documentation. https://docs.stripe.com/
7. OWASP Foundation. *OWASP Application Security Verification Standard*. https://owasp.org/www-project-application-security-verification-standard/

## 4. Final completion checklist

- [ ] Confirm each member’s legal name, address, email, and mobile number.
- [ ] Add mentor name, employee code, and contact details.
- [ ] Confirm the institution’s preferred title spelling: “Copyright” or “CopyRight”.
- [ ] Review author order; the spreadsheet identifies roll 2310991590 as team leader.
- [ ] Convert the paper to the target IEEE or selected journal/conference template.
- [ ] Add measured performance results if quantitative claims are required.
- [ ] Run the final test suite and retain the result for the submission record.
- [ ] Upload one response through the form using the team leader account.
