(() => {
  const get = (id) => document.getElementById(id);
  const idPattern = /^[a-f\d]{24}$/i;
  const chatStatus = get("workspace-chat-status");
  const menu = get("workspace-menu");
  const sidebar = get("workspace-sidebar");
  const teamHeader = get("workspace-team-header");
  const teamTabs = [...get("workspace-team-tabs").querySelectorAll("[data-team-tab]")];
  const backdrop = get("workspace-backdrop");
  const mobileMenu = matchMedia("(max-width: 900px)");
  const detailDialog = get("workspace-task-dialog");
  const createDialog = get("workspace-create-dialog");
  const form = get("workspace-create-form");
  const submit = form.querySelector('[type="submit"]');
  const assignee = get("workspace-task-assignee");
  const createError = get("workspace-create-error");
  const statusLabels = { todo: "To do", in_progress: "In progress", review: "In review", completed: "Completed", cancelled: "Cancelled" };
  const periodLabels = { overdue: "Overdue", today: "Today", upcoming: "Upcoming", unscheduled: "No due date" };
  const dateFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
  const yearDateFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
  let selectedTeam;
  let linkedMessage;
  let teamRequest;
  let teamFailure;
  let navigationVersion = 0;
  let actions;
  let workspaceInbox;
  let requestInbox;
  let inboxFailure;
  let lastInboxRefresh = 0;
  let inboxVersion = 0;
  let openSection;
  let switchConversation;
  let currentSection;
  let workRequest = 0;
  let workPeriod = "all";
  let latestGroups;
  let chatRequest = 0;
  let detailRequest = 0;
  let createContext;
  let saving = false;

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  async function request(url, options) {
    const response = await fetch(url, { cache: "no-store", ...options });
    const payload = await response.json();
    if (!response.ok) {
      const error = new Error(response.status === 429
        ? "The server received too many requests. Try again when the request limit resets."
        : payload.errors?.[0]?.msg || payload.message || payload.error || "Please try again.");
      error.status = response.status;
      if (response.status === 429) {
        const retrySeconds = Math.max(1, Number(response.headers.get("Retry-After")) || 30);
        error.retryAt = Date.now() + retrySeconds * 1000;
      }
      throw error;
    }
    return payload;
  }

  function teamUrl(team, tab = "chat", message) {
    const query = new URLSearchParams({ view: "teams" });
    if (team) {
      query.set("team", team);
      query.set("tab", tab);
    }
    if (message) query.set("message", message);
    return `?${query}`;
  }

  function personName(person) {
    return [person?.firstName, person?.lastName].filter(Boolean).join(" ") || person?.username || "Former member";
  }

  function statusLabel(status) {
    return statusLabels[status] || "Unknown status";
  }

  function localDateKey(date) {
    const parts = [date.getFullYear(), date.getMonth() + 1, date.getDate()];
    return parts.map((part) => String(part).padStart(2, "0")).join("-");
  }

  function dueDay(value) {
    // Existing tasks store dates from date inputs as midnight UTC.
    const date = new Date(value);
    if (value.endsWith("T00:00:00.000Z")) {
      return new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
    }
    return date;
  }

  function formatDate(date) {
    return (date.getFullYear() === new Date().getFullYear() ? dateFormat : yearDateFormat).format(date);
  }

  function taskGroups(tasks) {
    const todayKey = localDateKey(new Date());
    const groups = { overdue: [], today: [], upcoming: [], unscheduled: [] };
    for (const task of tasks) {
      if (!task.team) continue;
      const day = task.dueDate && localDateKey(dueDay(task.dueDate));
      if (!day) groups.unscheduled.push(task);
      else if (day < todayKey) groups.overdue.push(task);
      else if (day === todayKey) groups.today.push(task);
      else groups.upcoming.push(task);
    }
    return groups;
  }

  function workItem(tag, title, meta, date, marker) {
    const row = element(tag, "workspace-item");
    if (tag === "button") row.type = "button";
    const icon = element("span", "workspace-item-marker", marker === "mention" ? "@" : "");
    icon.dataset.marker = marker;
    icon.setAttribute("aria-hidden", "true");
    const copy = element("span", "workspace-item-copy");
    copy.append(element("span", "workspace-item-title", title), element("span", "workspace-item-meta", meta));
    const dateLabel = element("span", "workspace-item-date", date);
    row.append(icon, copy, dateLabel);
    return row;
  }

  function renderTaskGroups(groups) {
    const taskPanel = get("workspace-tasks");
    taskPanel.replaceChildren();
    for (const [period, items] of Object.entries(groups)) {
      const visible = workPeriod === "all" || workPeriod === period;
      if (!visible || !items.length) continue;
      const group = element("div", "workspace-group");
      group.dataset.period = period;
      group.append(element("h3", "", periodLabels[period]));
      for (const task of items) {
        const meta = `${task.team.name} · ${statusLabel(task.status)}`;
        const row = workItem("button", task.title, meta, task.dueDate && formatDate(dueDay(task.dueDate)), task.status);
        row.addEventListener("click", () => openTask(task._id));
        group.append(row);
      }
      taskPanel.append(group);
    }
    if (!taskPanel.childElementCount) {
      const emptyText = { all: "You have no open tasks here.", overdue: "You have no overdue tasks.", today: "You have no tasks due today.", upcoming: "You have no upcoming tasks." };
      taskPanel.append(element("p", "workspace-empty", emptyText[workPeriod]));
    }
  }

  function renderWork({ tasks }) {
    latestGroups = taskGroups(tasks);
    const total = Object.values(latestGroups).flat().length;
    get("workspace-count-all").textContent = total;
    get("workspace-count-overdue").textContent = latestGroups.overdue.length;
    get("workspace-count-today").textContent = latestGroups.today.length;
    get("workspace-count-upcoming").textContent = latestGroups.upcoming.length;
    get("workspace-work-filters").hidden = total === 0;
    if (!total) workPeriod = "all";
    for (const button of get("workspace-work-filters").querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String(button.dataset.workPeriod === workPeriod));
    }
    renderTaskGroups(latestGroups);
  }

  async function loadWork() {
    const version = ++workRequest;
    const grid = get("workspace-grid");
    const feedback = get("workspace-feedback");
    const firstTeam = get("workspace-first-team");
    const refresh = get("workspace-refresh");
    feedback.hidden = false;
    feedback.textContent = "Loading your work…";
    grid.hidden = true;
    firstTeam.hidden = true;
    refresh.hidden = true;
    try {
      const teams = await loadTeams();
      if (version !== workRequest) return;
      if (!teams.length) {
        feedback.hidden = true;
        firstTeam.hidden = false;
        return;
      }
      const { data } = await request("/api/dashboard/my-work?includeMentions=false");
      if (version !== workRequest) return;
      renderWork(data);
      feedback.hidden = true;
      grid.hidden = false;
      refresh.hidden = false;
    } catch (error) {
      if (version === workRequest) {
        feedback.textContent = `Couldn’t load your work. ${error.message}`;
        refresh.hidden = false;
      }
    }
  }

  function sourceLink(team, message) {
    const link = element("a", "workspace-source-link", "Open original message");
    link.href = teamUrl(team, "chat", message);
    return link;
  }

  async function openTask(taskId) {
    const version = ++detailRequest;
    const heading = get("workspace-task-heading");
    const details = get("workspace-task-details");
    heading.textContent = "Task details";
    details.textContent = "Loading task…";
    if (!detailDialog.open) detailDialog.showModal();
    try {
      const { data: { task } } = await request(`/api/tasks/${taskId}`);
      if (version !== detailRequest || !detailDialog.open) return;
      if (task.isOrphaned) throw new Error("This task is unavailable.");
      heading.textContent = task.title;
      const fields = {
        Team: task.team.name,
        Status: statusLabel(task.status),
        Priority: task.priority ? task.priority.charAt(0).toUpperCase() + task.priority.slice(1) : "Medium",
        Assignee: task.assignedTo ? personName(task.assignedTo) : "Unassigned",
        "Due date": task.dueDate ? formatDate(dueDay(task.dueDate)) : "No due date",
        "Created by": personName(task.createdBy),
      };
      const list = element("dl", "workspace-detail-meta");
      for (const [key, value] of Object.entries(fields)) {
        list.append(element("dt", "", key), element("dd", "", value));
      }
      details.replaceChildren(list);
      if (task.description) details.append(element("p", "workspace-detail-description", task.description));
      if (task.sourceMessage) details.append(sourceLink(task.team._id, task.sourceMessage));
    } catch (error) {
      if (version === detailRequest) details.textContent = error.message;
    }
  }

  function loadTeams() {
    if (teamFailure?.retryAt > Date.now()) return Promise.reject(teamFailure);
    if (!teamRequest) {
      teamRequest = request("/api/chat/conversations").then(({ conversations }) => conversations).catch((error) => {
        teamFailure = error;
        teamRequest = null;
        throw error;
      });
    }
    return teamRequest;
  }

  function activeTeam() {
    return selectedTeam;
  }

  function isTeamPanel(panel, teamId) {
    return currentSection === panel && selectedTeam?.id === teamId;
  }

  async function loadDirectory() {
    const list = get("workspace-team-list");
    list.textContent = "Loading teams…";
    actions.discover?.();
    try {
      const teams = await loadTeams();
      if (currentSection !== "teams") return;
      list.replaceChildren();
      for (const team of teams) {
        const card = element("a", "workspace-directory-card");
        card.href = teamUrl(team.id);
        card.append(element("h2", "", team.name));
        const members = team.members === 1 ? "1 member" : `${team.members} members`;
        card.append(element("p", "", team.description || members));
        if (team.description) card.append(element("small", "", members));
        list.append(card);
      }
      if (!teams.length) {
        list.append(element("p", "workspace-empty workspace-panel", "Your teams will appear here once you create or join one."));
      }
    } catch (error) {
      if (currentSection !== "teams") return;
      const notice = element("div", "workspace-panel workspace-empty");
      const retry = element("button", "workspace-button workspace-secondary", "Retry");
      retry.type = "button";
      retry.addEventListener("click", resolveLocation);
      const wait = (error.retryAt || 0) - Date.now();
      if (wait > 0) {
        retry.disabled = true;
        setTimeout(() => { retry.disabled = false; }, wait);
      }
      notice.append(element("p", "", `Couldn’t load teams. ${error.message}`), retry);
      list.replaceChildren(notice);
    }
  }

  async function readTeamTasks(team) {
    if (!team) return [];
    const tasks = [];
    for (let page = 1; isTeamPanel("tasks", team.id); page++) {
      const { data } = await request(`/api/tasks/team/${team.id}?limit=100&page=${page}`);
      for (const task of data.tasks) tasks.push({ ...task, team: { _id: team.id, name: team.name } });
      if (page >= data.pagination.pages) return tasks;
    }
    return [];
  }

  async function loadPeople() {
    const team = selectedTeam;
    if (!team) return;
    const list = get("workspace-people-list");
    list.textContent = "Loading people…";
    const controls = get("workspace-people-controls");
    if (controls) controls.hidden = !team.canManage;
    try {
      const { data } = await request(`/api/teams/${team.id}`);
      if (!isTeamPanel("people", team.id)) return;
      list.replaceChildren();
      const admin = data.team.admin;
      const members = data.team.members.filter(Boolean);
      for (const person of members) {
        const row = element("div", "workspace-person");
        const name = personName(person);
        const initials = name.split(" ").slice(0, 2).map((part) => part.charAt(0)).join("").toUpperCase();
        row.append(
          element("span", "workspace-account-avatar", initials),
          element("strong", "", name),
          element("span", "workspace-person-role", person._id === admin?._id ? "Team admin" : "Member"),
        );
        list.append(row);
      }
      if (!members.length) list.append(element("p", "workspace-empty", "No members to show."));
    } catch (error) {
      if (isTeamPanel("people", team.id)) list.textContent = `Couldn’t load people. ${error.message}`;
    }
  }

  function updateTeamHeader(section) {
    teamHeader.hidden = !selectedTeam;
    if (!selectedTeam) return;
    get("workspace-current-team").textContent = selectedTeam.name;
    for (const tab of teamTabs) {
      tab.href = teamUrl(selectedTeam.id, tab.dataset.teamTab);
      if (tab.dataset.teamTab === section) tab.setAttribute("aria-current", "page");
      else tab.removeAttribute("aria-current");
    }
  }

  async function resolveLocation() {
    const version = ++navigationVersion;
    const params = new URLSearchParams(location.search);
    const view = params.get("view");
    const oldTabs = { chat: "chat", tasks: "tasks", members: "people" };
    const teamId = params.get("team");
    selectedTeam = undefined;
    linkedMessage = undefined;
    if (view === "inbox" || view === "team-requests") {
      openSection("inbox");
      return;
    }
    if (view === "settings") {
      openSection("settings");
      return;
    }
    if (view !== "teams" && !Object.hasOwn(oldTabs, view)) {
      openSection("my-work");
      return;
    }

    if (!teamId && !Object.hasOwn(oldTabs, view)) {
      openSection("teams");
      return;
    }

    const wantedTab = oldTabs[view] || params.get("tab");
    const tab = ["chat", "tasks", "people"].includes(wantedTab) ? wantedTab : "chat";
    try {
      const teams = await loadTeams();
      if (version !== navigationVersion) return;
      selectedTeam = teamId ? teams.find(({ id }) => id === teamId) : teams[0];
    } catch {
      if (version !== navigationVersion) return;
      openSection("teams");
      return;
    }
    if (!selectedTeam) {
      history.replaceState(history.state, "", teamUrl());
      openSection("teams");
      return;
    }
    linkedMessage = idPattern.test(params.get("message")) ? params.get("message") : undefined;
    if (view !== "teams") history.replaceState(history.state, "", teamUrl(selectedTeam.id, tab, linkedMessage));
    openSection(tab);
  }

  function navigate(url) {
    if (location.search !== new URL(url, location.href).search) history.pushState(null, "", url);
    return resolveLocation();
  }

  function openTeam(id, tab = "chat") {
    teamRequest = undefined;
    return navigate(teamUrl(id, tab));
  }

  function openDirectory() {
    teamRequest = undefined;
    return navigate(teamUrl());
  }

  function activateChat() {
    const message = linkedMessage;
    linkedMessage = undefined;
    switchConversation(selectedTeam?.id || "", message);
  }

  async function readChat(team, message, render) {
    const version = ++chatRequest;
    chatStatus.replaceChildren();
    if (!team) return;
    const url = `/api/chat/messages/${team}`;
    const query = message ? `?${new URLSearchParams({ message })}` : "";
    try {
      let data;
      try {
        data = await request(`${url}${query}`);
      } catch (error) {
        if (version !== chatRequest) return;
        if (!message || error.status !== 404) throw error;
        chatStatus.textContent = "The original message is unavailable. Showing the latest messages.";
        data = await request(url);
      }
      if (version !== chatRequest) return;
      render(data.messages);
      if (message) {
        const target = get(`workspace-message-${message}`);
        if (target) {
          target.classList.add("workspace-highlight");
          const latest = element("a", "workspace-chat-context", "Back to latest messages");
          latest.href = teamUrl(team);
          chatStatus.append(latest);
          requestAnimationFrame(() => {
            if (version === chatRequest && currentSection === "chat") target.scrollIntoView({ block: "nearest" });
          });
        }
      }
    } catch (error) {
      if (version !== chatRequest) return;
      render([]);
      chatStatus.textContent = `Couldn’t load messages. ${error.message}`;
    }
  }

  function showChatWelcome(teamSelected = false) {
    const panel = element("div", "chat-welcome");
    panel.append(
      element("h3", "", teamSelected ? "No messages yet" : "Team chat"),
      element("p", "", teamSelected ? "Write a message to start the conversation." : "Select a team to see its messages."),
    );
    get("chatMessages").replaceChildren(panel);
  }

  async function openCreate(message, team) {
    if (createDialog.open) return;
    const context = { team, message: message._id };
    createContext = context;
    form.reset();
    assignee.length = 1;
    assignee.disabled = true;
    submit.disabled = false;
    createError.hidden = true;
    const preview = message.content?.trim() || message.fileName || "Attachment";
    get("workspace-message-preview").textContent = preview.length > 280 ? `${preview.slice(0, 277)}…` : preview;
    get("workspace-task-title").value = preview.replace(/\s+/g, " ").slice(0, 120);
    get("workspace-task-due").min = localDateKey(new Date());
    createDialog.showModal();
    get("workspace-task-title").select();
    try {
      const { data: { team: teamData } } = await request(`/api/teams/${team}`);
      if (createContext !== context) return;
      for (const member of teamData.members.filter(Boolean)) {
        assignee.add(new Option(personName(member), member._id));
      }
      assignee.disabled = false;
    } catch (error) {
      if (createContext !== context) return;
      createError.textContent = "Assignees are unavailable. You can create an unassigned task.";
      createError.hidden = false;
    }
  }

  function addMessageAction(node, message, team) {
    if (!idPattern.test(message._id)) return;
    node.id = `workspace-message-${message._id}`;
    if (!team || !["text", "file", "image"].includes(message.messageType)) return;
    const button = element("button", "workspace-message-action", "Create task");
    button.type = "button";
    button.addEventListener("click", () => openCreate(message, team));
    node.querySelector(".message-header").append(button);
  }

  function renderInbox(data) {
    const list = get("workspace-inbox-items");
    const unread = (item) => !data.seenAt || item.createdAt > data.seenAt;
    list.replaceChildren();

    function appendGroup(title, items, makeRow) {
      if (!items.length) return;
      const section = element("section", "workspace-inbox-group");
      const panel = element("div", "workspace-panel");
      section.append(element("h2", "", title), panel);
      for (const item of items) panel.append(makeRow(item));
      list.append(section);
    }

    appendGroup("Invitations and requests", data.incoming, (item) => {
      const name = personName(item.invitedBy);
      const team = item.team?.name || "a deleted team";
      const title = item.type === "invitation" ? `${name} invited you to ${team}` : `${name} wants to join ${team}`;
      return invitationRow(item, title, unread(item), [
        ["Accept", () => respondToInbox(item, "accept")],
        ["Decline", () => respondToInbox(item, "reject")],
      ]);
    });
    appendGroup("Mentions", data.mentions, (item) => {
      const content = item.content || "Attachment";
      const preview = content.length > 100 ? `${content.slice(0, 97)}…` : content;
      const row = workItem("a", preview, `${personName(item.sender)} · ${item.team.name}`, formatDate(new Date(item.createdAt)), "mention");
      row.href = teamUrl(item.team._id, "chat", item._id);
      row.classList.toggle("workspace-inbox-unread", unread(item));
      if (unread(item)) row.setAttribute("aria-label", `Unread mention: ${preview}`);
      return row;
    });
    appendGroup("Requests you sent", data.sent, (item) => invitationRow(item, item.team?.name || "Deleted team", false, [
      ["Cancel request", () => cancelInboxRequest(item)],
    ]));
    if (!list.childElementCount) {
      list.append(element("p", "workspace-panel workspace-empty", "Mentions, invitations, and team requests will appear here."));
    }
  }

  function invitationRow(item, title, unread, options) {
    const row = element("article", "workspace-inbox-request");
    row.classList.toggle("workspace-inbox-unread", unread);
    const body = element("div", "workspace-inbox-request-copy");
    const heading = element("strong", "", title);
    if (unread) heading.setAttribute("aria-label", `Unread: ${title}`);
    body.append(heading);
    if (item.message) body.append(element("p", "", item.message));
    const controls = element("div", "workspace-inbox-controls");
    for (const [label, action] of options) {
      const kind = label === "Accept" ? "workspace-primary" : "workspace-secondary";
      const button = element("button", `workspace-button ${kind}`, label);
      button.type = "button";
      button.addEventListener("click", async () => {
        for (const control of controls.children) control.disabled = true;
        try {
          await action();
        } catch (error) {
          get("workspace-inbox-feedback").textContent = error.message;
        } finally {
          for (const control of controls.children) control.disabled = false;
        }
      });
      controls.append(button);
    }
    row.append(body, controls);
    return row;
  }

  function jsonPost(body) {
    return { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
  }

  async function respondToInbox(item, response) {
    await request("/api/invitations/respond", jsonPost({ invitationId: item._id, response }));
    teamRequest = undefined;
    await refreshInbox(true);
  }

  async function cancelInboxRequest(item) {
    await request(`/api/invitations/${item._id}/cancel`, { method: "POST" });
    await refreshInbox(true);
  }

  async function markInboxRead() {
    if (!workspaceInbox?.unread) return;
    const button = get("workspace-inbox-read");
    button.disabled = true;
    try {
      await request("/api/dashboard/inbox/read", jsonPost({ through: workspaceInbox.asOf }));
      await refreshInbox(true);
    } catch (error) {
      get("workspace-inbox-feedback").textContent = error.message;
    } finally {
      button.disabled = false;
    }
  }

  function refreshInbox(force = false) {
    const feedback = get("workspace-inbox-feedback");
    if (inboxFailure?.retryAt > Date.now()) {
      if (currentSection === "inbox") feedback.textContent = `Couldn’t load Inbox. ${inboxFailure.message}`;
      return Promise.resolve();
    }
    if (requestInbox && !force) return requestInbox;
    const version = ++inboxVersion;
    if (currentSection === "inbox" && !workspaceInbox) feedback.textContent = "Loading Inbox…";
    requestInbox = request("/api/dashboard/inbox").then(({ data }) => {
      if (version !== inboxVersion) return;
      workspaceInbox = data;
      lastInboxRefresh = Date.now();
      const badge = get("workspace-inbox-count");
      badge.hidden = !data.unread;
      badge.textContent = data.unread ? String(Math.min(data.unread, 99)) + (data.unread > 99 ? "+" : "") : "";
      if (data.unread) badge.setAttribute("aria-label", `${data.unread} unread`);
      else badge.removeAttribute("aria-label");
      get("workspace-inbox-read").hidden = !data.unread;
      feedback.textContent = "";
      if (currentSection === "inbox") renderInbox(data);
    }).catch((error) => {
      if (version !== inboxVersion) return;
      inboxFailure = error;
      if (currentSection === "inbox") feedback.textContent = `Couldn’t load Inbox. ${error.message}`;
    }).finally(() => {
      if (version === inboxVersion) requestInbox = undefined;
    });
    return requestInbox;
  }

  async function createTask(event) {
    event.preventDefault();
    if (!createContext || saving) return;
    const values = new FormData(form);
    const scope = { ...createContext };
    const payload = { title: values.get("title").trim(), team: scope.team, sourceMessage: scope.message };
    if (values.get("assignedTo")) payload.assignedTo = values.get("assignedTo");
    if (values.get("dueDate")) payload.dueDate = values.get("dueDate");
    saving = true;
    submit.disabled = true;
    const cancelButtons = createDialog.querySelectorAll("[data-workspace-cancel]");
    cancelButtons.forEach((button) => { button.disabled = true; });
    createError.hidden = true;
    try {
      const { data: { task } } = await request("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      createDialog.close();
      openTask(task._id);
      if (currentSection === "my-work") loadWork();
    } catch (error) {
      createError.textContent = error.message;
      createError.hidden = false;
    } finally {
      saving = false;
      submit.disabled = false;
      cancelButtons.forEach((button) => { button.disabled = false; });
    }
  }

  function closeMenu(restoreFocus = false) {
    sidebar.classList.remove("workspace-sidebar-open");
    menu.setAttribute("aria-expanded", "false");
    backdrop.hidden = true;
    if (restoreFocus) menu.focus();
  }

  function start(show, switchTeam, featureActions) {
    openSection = show;
    switchConversation = switchTeam;
    actions = featureActions;
    const profile = get("workspace-profile");
    const links = [
      ...sidebar.querySelectorAll("[data-section]"),
      get("workspace-settings-link"),
      get("workspace-all-teams"),
      ...teamTabs,
    ];
    for (const link of links) {
      link.addEventListener("click", (event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        profile.open = false;
        navigate(link.href);
        if (sidebar.classList.contains("workspace-sidebar-open")) closeMenu(true);
      });
    }
    window.addEventListener("popstate", resolveLocation);
    const controls = {
      "workspace-edit-team": "edit",
      "workspace-manage-people": "manage",
      "workspace-invite-people": "invite",
      "workspace-delete-team": "remove",
    };
    for (const [id, action] of Object.entries(controls)) {
      get(id)?.addEventListener("click", () => {
        if (selectedTeam?.canManage) actions[action]?.(action === "invite" ? selectedTeam : selectedTeam.id);
      });
    }
    menu.addEventListener("click", () => {
      const expanded = sidebar.classList.toggle("workspace-sidebar-open");
      menu.setAttribute("aria-expanded", String(expanded));
      backdrop.hidden = !expanded;
      if (expanded) sidebar.querySelector('[aria-current="page"]')?.focus();
    });
    backdrop.addEventListener("click", () => closeMenu(true));
    mobileMenu.addEventListener("change", () => closeMenu());
    document.addEventListener("keydown", (event) => {
      if (!sidebar.classList.contains("workspace-sidebar-open")) return;
      if (event.key === "Escape") closeMenu(true);
      if (event.key !== "Tab") return;

      const controls = [...sidebar.querySelectorAll("a[href], summary")].filter((control) => control.getClientRects().length);
      const first = controls[0];
      const last = controls[controls.length - 1];
      const edge = event.shiftKey ? first : last;
      if (document.activeElement === edge) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    });
    get("workspace-refresh").addEventListener("click", () => {
      teamRequest = undefined;
      loadWork();
    });
    get("workspace-inbox-read").addEventListener("click", markInboxRead);
    window.addEventListener("focus", () => {
      if (Date.now() - lastInboxRefresh > 30000) refreshInbox();
    });
    setInterval(() => {
      if (!document.hidden) refreshInbox();
    }, 60000);
    const metrics = document.querySelectorAll("[data-work-period]");
    for (const metric of metrics) {
      metric.addEventListener("click", () => {
        workPeriod = metric.dataset.workPeriod;
        for (const button of metrics) button.setAttribute("aria-pressed", String(button === metric));
        if (latestGroups) renderTaskGroups(latestGroups);
      });
    }
    if (window.visualViewport) {
      const syncViewport = () => {
        if (window.visualViewport.scale === 1) {
          document.documentElement.style.setProperty("--workspace-viewport", `${window.visualViewport.height}px`);
        }
      };
      window.visualViewport.addEventListener("resize", syncViewport);
      syncViewport();
    }
    form.addEventListener("submit", createTask);
    createDialog.addEventListener("cancel", (event) => { if (saving) event.preventDefault(); });
    createDialog.addEventListener("close", () => { createContext = undefined; });
    createDialog.querySelectorAll("[data-workspace-cancel]").forEach((button) => {
      button.addEventListener("click", () => { if (!saving) createDialog.close(); });
    });
    resolveLocation();
    refreshInbox();
  }

  function sectionChanged(section) {
    currentSection = section;
    updateTeamHeader(section);
    const activeSection = ["chat", "tasks", "people"].includes(section) ? "teams" : section;
    for (const link of sidebar.querySelectorAll("[data-section]")) {
      const active = link.dataset.section === activeSection;
      link.classList.toggle("active", active);
      if (active) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
    if (section === "my-work") loadWork();
  }

  window.workspace = {
    start, sectionChanged, activateChat, openChat: openTeam, openTeam, openDirectory, activeTeam,
    isTeamPanel, loadDirectory, readTeamTasks, loadPeople, readChat, showChatWelcome,
    addMessageAction, openTask, sourceLink, statusLabel, refreshInbox,
  };
})();
