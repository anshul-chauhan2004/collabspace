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
  let selectedDmUser;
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
  let workPeriod = "focus";
  let taskBoardState = { view: "board", assignee: "all", priority: "all", due: "all", query: "" };
  let latestGroups;
  let latestTeams = [];
  let latestEvents = [];
  let eventArrivalTimer;
  let eventTickInterval;
  let eventMode = "datetime";
  let chatRequest = 0;
  let detailRequest = 0;
  let createContext;
  let saving = false;
  let searchTimer;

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

  function dmUrl(userId) {
    const query = new URLSearchParams({ view: "dm" });
    if (userId) query.set("user", userId);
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

  function workItem(tag, title, meta, date, marker, priority) {
    const row = element(tag, "workspace-item");
    if (tag === "button") row.type = "button";
    const icon = element("span", "workspace-item-marker", marker === "mention" ? "@" : "");
    icon.dataset.marker = marker;
    icon.setAttribute("aria-hidden", "true");
    const copy = element("span", "workspace-item-copy");
    copy.append(element("span", "workspace-item-title", title), element("span", "workspace-item-meta", meta));
    const right = element("span", "workspace-item-right");
    if (priority) {
      const pKey = String(priority).toLowerCase();
      right.append(element("span", `workspace-badge workspace-badge-priority priority-${pKey}`, pKey.charAt(0).toUpperCase() + pKey.slice(1)));
    }
    if (date) right.append(element("span", "workspace-item-date", date));
    row.append(icon, copy, right);
    return row;
  }

  function priorityLabelText(priority) {
    const map = { low: "Low", medium: "Med", high: "High", urgent: "Urgent" };
    return map[String(priority || "medium").toLowerCase()] || "Med";
  }

  function timeAgo(value) {
    const diffSec = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 1000));
    if (diffSec < 60) return "Just now";
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `${mins} ${mins === 1 ? "min" : "mins"} ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
    const days = Math.floor(hours / 24);
    if (days < 7) return `${days} ${days === 1 ? "day" : "days"} ago`;
    return formatDate(new Date(value));
  }

  function makeAvatarNode(person, className = "workspace-avatar-sm") {
    const name = personName(person);
    const initials = teamInitials(name);
    if (person?.avatar) {
      const img = document.createElement("img");
      img.className = `${className} is-photo`;
      img.src = person.avatar;
      img.alt = name;
      return img;
    }
    const badge = element("span", className, initials);
    badge.setAttribute("aria-hidden", "true");
    return badge;
  }

  function buildFocusTaskRow(task) {
    const row = element("div", "workspace-focus-row");
    const check = element("button", "workspace-focus-check");
    check.type = "button";
    check.setAttribute("aria-label", `Mark ${task.title} complete`);
    check.innerHTML = "";
    check.addEventListener("click", async (event) => {
      event.stopPropagation();
      if (check.disabled) return;
      check.disabled = true;
      row.classList.add("is-completing");
      try {
        await request(`/api/tasks/${task._id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: "completed" }),
        });
        loadWork();
      } catch {
        check.disabled = false;
        row.classList.remove("is-completing");
      }
    });

    const mainBtn = element("button", "workspace-focus-main");
    mainBtn.type = "button";
    mainBtn.addEventListener("click", () => openTask(task._id));

    const titleEl = element("span", "workspace-focus-title", task.title);
    const subRow = element("span", "workspace-focus-sub");
    const pKey = String(task.priority || "medium").toLowerCase();
    const pWrap = element("span", "workspace-focus-priority-wrap");
    pWrap.append(
      element("span", "workspace-focus-priority-label", "Priority: "),
      element("span", `workspace-focus-priority priority-${pKey}`, priorityLabelText(pKey)),
    );
    subRow.append(pWrap);
    if (task.team?.name) {
      subRow.append(element("span", "workspace-focus-meta", `· ${task.team.name}`));
    }
    if (task.dueDate) {
      subRow.append(element("span", "workspace-focus-meta", `· Due ${formatDate(dueDay(task.dueDate))}`));
    }

    mainBtn.append(titleEl, subRow);
    row.append(check, mainBtn);
    return row;
  }

  function pickFocusTasks(groups) {
    const priorityRank = { urgent: 0, high: 1, medium: 2, low: 3 };
    const ordered = [...groups.today, ...groups.overdue, ...groups.upcoming, ...groups.unscheduled];
    const rankBucket = (task) => {
      const day = task.dueDate && localDateKey(dueDay(task.dueDate));
      const todayKey = localDateKey(new Date());
      if (day && day === todayKey) return 0;
      if (day && day < todayKey) return 1;
      return 2;
    };
    return ordered
      .sort((a, b) => {
        const bucketDiff = rankBucket(a) - rankBucket(b);
        if (bucketDiff !== 0) return bucketDiff;
        return (priorityRank[a.priority] ?? 2) - (priorityRank[b.priority] ?? 2);
      })
      .slice(0, 4);
  }

  function renderTaskGroups(groups) {
    const taskPanel = get("workspace-tasks");
    taskPanel.replaceChildren();
    if (workPeriod === "focus") {
      const focusTasks = pickFocusTasks(groups);
      for (const task of focusTasks) {
        taskPanel.append(buildFocusTaskRow(task));
      }
    } else {
      for (const [period, items] of Object.entries(groups)) {
        const visible = workPeriod === "all" || workPeriod === period;
        if (!visible || !items.length) continue;
        const group = element("div", "workspace-group");
        group.dataset.period = period;
        if (workPeriod === "all") group.append(element("h3", "", periodLabels[period]));
        for (const task of items) {
          group.append(buildFocusTaskRow(task));
        }
        taskPanel.append(group);
      }
    }
    if (!taskPanel.childElementCount) {
      const emptyBox = element("div", "workspace-empty-card");
      const badge = element("span", "workspace-empty-badge", "✓");
      badge.setAttribute("aria-hidden", "true");
      const emptyTitles = {
        focus: "No tasks queued for today",
        all: "You’re all caught up",
        overdue: "No overdue tasks",
        today: "Nothing due today",
        upcoming: "No upcoming tasks",
      };
      const emptyText = {
        focus: "Use + Add task… below to capture today’s top priority, or jump into a team.",
        all: "No open tasks are assigned to you right now.",
        overdue: "Everything scheduled before today is already wrapped up.",
        today: "You have no tasks with a due date set for today.",
        upcoming: "Tasks with future due dates will appear here automatically.",
      };
      const heading = element("h3", "", emptyTitles[workPeriod] || emptyTitles.all);
      const copy = element("p", "", emptyText[workPeriod] || emptyText.all);
      emptyBox.append(badge, heading, copy);
      taskPanel.append(emptyBox);
    }
  }

  function teamInitials(name) {
    const parts = String(name || "T").trim().split(/[\s_-]+/).filter(Boolean);
    return (parts.slice(0, 2).map((p) => p.charAt(0)).join("") || "T").toUpperCase();
  }

  function renderMentionText(container, text) {
    const source = String(text || "");
    const parts = source.split(/(@[a-zA-Z0-9._-]+)/g);
    for (const part of parts) {
      if (part.startsWith("@") && part.length > 1) {
        container.append(element("span", "workspace-mention-token", part));
      } else if (part) {
        container.append(document.createTextNode(part));
      }
    }
  }

  function renderRecentActivity(mentions = [], activity = []) {
    const feed = get("workspace-activity-feed");
    if (!feed) return;
    feed.replaceChildren();
    const seenIds = new Set();
    const merged = [];
    for (const item of [...mentions, ...activity]) {
      if (!item?._id || !item?.team?._id || seenIds.has(String(item._id))) continue;
      seenIds.add(String(item._id));
      merged.push(item);
    }
    merged.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    const items = merged.slice(0, 3);
    if (!items.length) {
      feed.append(element("p", "workspace-empty", "No recent messages yet. Jump into a channel to start a conversation."));
      return;
    }
    for (const item of items) {
      const row = element("a", "workspace-activity-row");
      row.href = teamUrl(item.team._id, "chat", item._id);
      row.addEventListener("click", (event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        navigate(row.href);
      });
      const avatar = makeAvatarNode(item.sender, "workspace-activity-avatar");
      const body = element("span", "workspace-activity-body");
      const head = element("span", "workspace-activity-head");
      head.append(
        element("strong", "workspace-activity-author", personName(item.sender)),
        element("span", "workspace-activity-time", timeAgo(item.createdAt)),
      );
      const previewText = item.content?.trim() || (item.fileName ? `Shared ${item.fileName}` : "Shared an attachment");
      const preview = element("span", "workspace-activity-text");
      renderMentionText(preview, previewText.length > 120 ? `${previewText.slice(0, 117)}…` : previewText);
      body.append(head, preview);
      row.append(avatar, body);
      feed.append(row);
    }
  }

  function renderSidebarChannelsAndDMs(teams = []) {
    latestTeams = teams;
    const channelsGroup = get("workspace-channels-group");
    const channelsList = get("workspace-sidebar-channels");
    const dmsGroup = get("workspace-dms-group");
    const dmsList = get("workspace-sidebar-dms");
    const selfId = document.body.dataset.userId || "";

    if (channelsGroup && channelsList) {
      channelsList.replaceChildren();
      for (const team of teams.slice(0, 6)) {
        const li = document.createElement("li");
        const link = element("a", "workspace-sidebar-sublink");
        link.href = teamUrl(team.id, "chat");
        link.dataset.channelTeamId = team.id;
        if (selectedTeam?.id === team.id) link.classList.add("is-active");
        const icon = element("span", "workspace-channel-prefix", "#");
        icon.setAttribute("aria-hidden", "true");
        const label = element("span", "workspace-sidebar-sublabel", team.name);
        link.append(icon, label);
        link.addEventListener("click", (event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          navigate(link.href);
          if (sidebar.classList.contains("workspace-sidebar-open")) closeMenu(true);
        });
        li.append(link);
        channelsList.append(li);
      }
      channelsGroup.hidden = !channelsList.childElementCount;
    }

    if (dmsGroup && dmsList) {
      dmsList.replaceChildren();
      const seenUsers = new Set();
      const teammates = [];
      for (const team of teams) {
        for (const member of team.memberList || []) {
          const memberId = String(member.id || "");
          if (!memberId || memberId === selfId || seenUsers.has(memberId)) continue;
          seenUsers.add(memberId);
          teammates.push({ ...member, teamId: team.id });
        }
      }
      for (const person of teammates.slice(0, 6)) {
        const li = document.createElement("li");
        const link = element("a", "workspace-sidebar-sublink");
        link.href = dmUrl(person.id);
        link.dataset.dmUserId = person.id;
        link.title = formatPresence(person);
        if (selectedDmUser === person.id) link.classList.add("is-active");
        const dot = element("span", `workspace-dm-dot${person.online ? " is-online" : ""}`);
        dot.setAttribute("aria-hidden", "true");
        const label = element("span", "workspace-sidebar-sublabel", person.name);
        link.append(dot, label);
        link.addEventListener("click", (event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          navigate(link.href);
          if (sidebar.classList.contains("workspace-sidebar-open")) closeMenu(true);
        });
        li.append(link);
        dmsList.append(li);
      }
      dmsGroup.hidden = !dmsList.childElementCount;
    }
  }

  function renderHomeTeams(teams) {
    const container = get("workspace-home-teams");
    if (!container) return;
    container.replaceChildren();
    for (const team of teams.slice(0, 3)) {
      const row = element("a", "workspace-home-team-row");
      row.href = teamUrl(team.id, "chat");
      row.addEventListener("click", (event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        navigate(row.href);
      });
      const mark = element("span", "workspace-team-mark", teamInitials(team.name));
      mark.setAttribute("aria-hidden", "true");
      const info = element("span", "workspace-home-team-info");
      const subText = team.description?.trim()
        ? team.description.trim()
        : (team.members === 1 ? "1 member" : `${team.members} members`);
      info.append(element("strong", "", team.name), element("small", "", subText));

      const right = element("span", "workspace-home-team-avatars");
      const previews = (team.memberList || []).slice(0, 2);
      for (const member of previews) {
        right.append(makeAvatarNode({ firstName: member.name, avatar: member.avatar }, "workspace-mini-avatar"));
      }
      const dot = element("span", `workspace-team-presence${team.onlineMembers > 0 ? " is-online" : ""}`);
      dot.setAttribute("aria-hidden", "true");
      right.append(dot);

      row.append(mark, info, right);
      container.append(row);
    }
  }

  function formatEventCountdown(ms) {
    if (ms <= 0) return "Starting now";
    const totalSec = Math.ceil(ms / 1000);
    if (totalSec < 60) return `In ${totalSec}s`;
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    if (mins < 60) return secs > 0 && mins < 10 ? `In ${mins}m ${secs}s` : `In ${mins} min`;
    const hours = Math.floor(mins / 60);
    const remMins = mins % 60;
    if (hours < 24) return remMins ? `In ${hours}h ${remMins}m` : `In ${hours}h`;
    const days = Math.floor(hours / 24);
    return `In ${days} ${days === 1 ? "day" : "days"}`;
  }

  function formatEventDateTime(iso) {
    const d = new Date(iso);
    const timeStr = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    if (localDateKey(d) === localDateKey(new Date())) return `Today, ${timeStr}`;
    return `${formatDate(d)}, ${timeStr}`;
  }

  function showReminderToast(title) {
    const existing = document.getElementById("workspace-reminder-toast");
    if (existing) existing.remove();
    const toast = element("div", "workspace-reminder-toast");
    toast.id = "workspace-reminder-toast";
    toast.setAttribute("role", "status");
    const copy = element("div", "workspace-reminder-toast-copy");
    copy.append(
      element("strong", "", "Scheduled reminder arrived"),
      element("span", "", title),
    );
    const inboxBtn = element("button", "workspace-button workspace-primary workspace-btn-sm", "Open Inbox");
    inboxBtn.type = "button";
    inboxBtn.addEventListener("click", () => {
      toast.remove();
      navigate("?view=inbox");
    });
    const closeBtn = element("button", "workspace-close", "×");
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "Dismiss notification");
    closeBtn.addEventListener("click", () => toast.remove());
    toast.append(copy, inboxBtn, closeBtn);
    document.body.append(toast);
    setTimeout(() => toast.remove(), 12000);
  }

  function armNextEventTimer() {
    clearTimeout(eventArrivalTimer);
    clearInterval(eventTickInterval);
    if (!latestEvents.length) return;

    const next = latestEvents[0];
    const targetMs = new Date(next.scheduledFor).getTime();
    const diff = targetMs - Date.now();

    if (diff <= 0) {
      refreshInbox(true);
      loadScheduledEvents();
      return;
    }

    const waitMs = Math.min(diff + 350, 2147483647);
    eventArrivalTimer = setTimeout(async () => {
      await refreshInbox(true);
      await loadScheduledEvents();
      showReminderToast(next.title);
    }, waitMs);

    if (diff < 24 * 60 * 60 * 1000) {
      eventTickInterval = setInterval(() => {
        const countdownEl = document.getElementById("workspace-event-countdown");
        if (!countdownEl) return;
        const left = targetMs - Date.now();
        if (left <= 0) {
          clearInterval(eventTickInterval);
          countdownEl.textContent = "Arriving…";
        } else {
          countdownEl.textContent = formatEventCountdown(left);
        }
      }, 1000);
    }
  }

  async function loadScheduledEvents() {
    try {
      const { data } = await request("/api/dashboard/events");
      latestEvents = data.events || [];
      renderUpcomingEvent(latestGroups ? Object.values(latestGroups).flat() : []);
      armNextEventTimer();
    } catch {
      // Keep current display if events fail to fetch
    }
  }

  function renderUpcomingEvent(tasks = []) {
    const container = get("workspace-upcoming-event");
    if (!container) return;
    container.replaceChildren();

    const scheduled = latestEvents[0];
    const upcomingTask = !scheduled ? tasks.find((t) => t.dueDate) : null;
    const title = scheduled
      ? scheduled.title
      : (upcomingTask ? upcomingTask.title : "No upcoming events");

    const card = element("div", "workspace-event-tile");
    const icon = element("span", "workspace-event-icon");
    icon.innerHTML = scheduled?.mode === "timer"
      ? `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="13" r="8"></circle><path d="M12 9v4l2 2"></path><path d="M5 3L2 6"></path><path d="M22 6l-3-3"></path><line x1="12" y1="2" x2="12" y2="5"></line></svg>`
      : `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>`;

    const copy = element("div", "workspace-event-copy");
    copy.append(element("strong", "", title));
    if (scheduled) {
      const metaRow = element("div", "workspace-event-meta-row");
      const countdown = element("span", "workspace-event-countdown", formatEventCountdown(new Date(scheduled.scheduledFor).getTime() - Date.now()));
      countdown.id = "workspace-event-countdown";
      const when = element("small", "", formatEventDateTime(scheduled.scheduledFor));
      metaRow.append(countdown, when);
      copy.append(metaRow);
    } else if (upcomingTask) {
      copy.append(element("small", "", `Task due ${formatDate(dueDay(upcomingTask.dueDate))}`));
    } else {
      copy.append(element("small", "", "Add a date or countdown timer"));
    }

    const editBtn = element("button", "workspace-event-more", "⋯");
    editBtn.type = "button";
    editBtn.setAttribute("aria-label", "Manage scheduled events and timers");
    editBtn.addEventListener("click", () => openEventDialog());

    card.append(icon, copy, editBtn);
    container.append(card);
  }

  function renderWork({ tasks, mentions = [], activity = [] }, teams = []) {
    latestGroups = taskGroups(tasks);
    const total = Object.values(latestGroups).flat().length;
    get("workspace-count-all").textContent = total;
    get("workspace-count-overdue").textContent = latestGroups.overdue.length;
    get("workspace-count-today").textContent = latestGroups.today.length;
    get("workspace-count-upcoming").textContent = latestGroups.upcoming.length;
    if (get("workspace-stat-open")) get("workspace-stat-open").textContent = total;
    if (get("workspace-stat-today")) get("workspace-stat-today").textContent = latestGroups.today.length;
    if (get("workspace-stat-overdue")) get("workspace-stat-overdue").textContent = latestGroups.overdue.length;
    if (get("workspace-stat-teams")) get("workspace-stat-teams").textContent = teams.length;

    const todayCard = get("workspace-stat-today-card");
    const todayPill = get("workspace-stat-today-pill");
    const hasToday = latestGroups.today.length > 0;
    if (todayCard) todayCard.classList.toggle("is-today-alert", hasToday);
    if (todayPill) {
      todayPill.hidden = !hasToday;
      todayPill.textContent = String(latestGroups.today.length);
    }

    const overdueCard = get("workspace-stat-overdue-card");
    if (overdueCard) overdueCard.classList.toggle("is-alert", latestGroups.overdue.length > 0);
    renderHomeTeams(teams);
    renderRecentActivity(mentions, activity);
    renderUpcomingEvent(tasks);
    get("workspace-work-filters").hidden = total === 0;
    if (!total) workPeriod = "focus";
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
      const [teams, workRes] = await Promise.all([
        loadTeams(),
        request("/api/dashboard/my-work?includeMentions=true&includeActivity=true"),
      ]);
      renderSidebarChannelsAndDMs(teams);
      if (version !== workRequest) return;
      if (!teams.length) {
        feedback.hidden = true;
        firstTeam.hidden = false;
        loadScheduledEvents();
        return;
      }
      renderWork(workRes.data, teams);
      loadScheduledEvents();
      feedback.hidden = true;
      grid.hidden = false;
      refresh.hidden = true;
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

  function renderTaskDetail(task) {
    const details = get("workspace-task-details");
    const statusOptions = [
      ["todo", "To do"],
      ["in_progress", "In progress"],
      ["review", "In review"],
      ["completed", "Completed"],
    ];
    const priorityOptions = [
      ["low", "Low"],
      ["medium", "Medium"],
      ["high", "High"],
      ["urgent", "Urgent"],
    ];

    const badges = element("div", "workspace-detail-badges");
    const statusBadge = element("span", `workspace-badge workspace-badge-status status-${task.status || "todo"}`, statusLabel(task.status));
    const priorityKey = task.priority || "medium";
    const priorityBadge = element(
      "span",
      `workspace-badge workspace-badge-priority priority-${priorityKey}`,
      `${priorityKey.charAt(0).toUpperCase() + priorityKey.slice(1)} priority`
    );
    const teamChip = element("a", "workspace-badge workspace-badge-team", task.team.name);
    teamChip.href = teamUrl(task.team._id, "tasks");
    badges.append(statusBadge, priorityBadge, teamChip);

    const feedback = element("p", "workspace-detail-status");
    feedback.hidden = true;

    async function updateField(patch, message) {
      feedback.hidden = false;
      feedback.className = "workspace-detail-status";
      feedback.textContent = "Saving…";
      try {
        const { data } = await request(`/api/tasks/${task._id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        });
        const updated = data?.task || { ...task, ...patch };
        feedback.textContent = message;
        if (currentSection === "my-work") loadWork();
        if (currentSection === "tasks") (window.loadTasks || window.loadTasksData)?.();
        renderTaskDetail({ ...task, ...updated, team: task.team, createdBy: task.createdBy });
      } catch (err) {
        feedback.className = "workspace-detail-status is-error";
        feedback.textContent = err.message;
      }
    }

    const metaGrid = element("div", "workspace-detail-grid");

    // Status selector
    const statusCell = element("div", "workspace-detail-cell");
    const statusLbl = element("label", "", "Status");
    const statusSelect = element("select", "workspace-select workspace-select-sm");
    for (const [val, label] of statusOptions) {
      const opt = element("option", "", label);
      opt.value = val;
      if (val === task.status) opt.selected = true;
      statusSelect.append(opt);
    }
    statusSelect.addEventListener("change", () => updateField({ status: statusSelect.value }, "Status updated."));
    statusCell.append(statusLbl, statusSelect);

    // Priority selector
    const priorityCell = element("div", "workspace-detail-cell");
    const priorityLbl = element("label", "", "Priority");
    const prioritySelect = element("select", "workspace-select workspace-select-sm");
    for (const [val, label] of priorityOptions) {
      const opt = element("option", "", label);
      opt.value = val;
      if (val === priorityKey) opt.selected = true;
      prioritySelect.append(opt);
    }
    prioritySelect.addEventListener("change", () => updateField({ priority: prioritySelect.value }, "Priority updated."));
    priorityCell.append(priorityLbl, prioritySelect);

    // Assignee
    const assigneeCell = element("div", "workspace-detail-cell");
    assigneeCell.append(
      element("span", "workspace-detail-label", "Assignee"),
      element("span", "workspace-detail-val", task.assignedTo ? personName(task.assignedTo) : "Unassigned")
    );

    // Due date
    const dueCell = element("div", "workspace-detail-cell");
    const isOverdue = task.dueDate && localDateKey(dueDay(task.dueDate)) < localDateKey(new Date()) && task.status !== "completed";
    const dueText = task.dueDate ? formatDate(dueDay(task.dueDate)) : "No due date";
    const dueVal = element("span", `workspace-detail-val${isOverdue ? " is-overdue" : ""}`, isOverdue ? `${dueText} (Overdue)` : dueText);
    dueCell.append(element("span", "workspace-detail-label", "Due date"), dueVal);

    // Created by
    const creatorCell = element("div", "workspace-detail-cell");
    creatorCell.append(
      element("span", "workspace-detail-label", "Created by"),
      element("span", "workspace-detail-val", personName(task.createdBy))
    );

    // Team
    const teamCell = element("div", "workspace-detail-cell");
    const teamValLink = element("a", "workspace-detail-link", task.team.name);
    teamValLink.href = teamUrl(task.team._id, "tasks");
    teamCell.append(element("span", "workspace-detail-label", "Team"), teamValLink);

    metaGrid.append(statusCell, priorityCell, assigneeCell, dueCell, creatorCell, teamCell);

    // Description box
    const descBox = element("div", "workspace-detail-desc-box");
    descBox.append(
      element("span", "workspace-detail-label", "Description"),
      element("p", "workspace-detail-description", task.description || "No description provided.")
    );

    // Comments section
    const commentsWrap = element("div", "workspace-detail-comments");
    const commentsList = element("div", "workspace-comments-list");
    const comments = Array.isArray(task.comments) ? task.comments : [];
    commentsWrap.append(element("span", "workspace-detail-label", `Comments (${comments.length})`));
    if (comments.length) {
      for (const c of comments) {
        const item = element("div", "workspace-comment-item");
        const head = element("div", "workspace-comment-head");
        head.append(
          element("strong", "", personName(c.author)),
          element("span", "", c.createdAt ? formatDate(new Date(c.createdAt)) : "")
        );
        item.append(head, element("p", "", c.content || ""));
        commentsList.append(item);
      }
    } else {
      commentsList.append(element("p", "workspace-comment-empty", "No comments yet."));
    }

    const commentForm = element("form", "workspace-comment-form");
    const commentInput = element("input", "workspace-comment-input");
    commentInput.type = "text";
    commentInput.placeholder = "Write a comment…";
    commentInput.required = true;
    const commentBtn = element("button", "workspace-button workspace-secondary workspace-btn-sm", "Comment");
    commentBtn.type = "submit";
    commentForm.append(commentInput, commentBtn);
    commentForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const content = commentInput.value.trim();
      if (!content) return;
      commentBtn.disabled = true;
      try {
        await request(`/api/tasks/${task._id}/comments`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content }),
        });
        openTask(task._id);
      } catch (err) {
        feedback.hidden = false;
        feedback.className = "workspace-detail-status is-error";
        feedback.textContent = err.message;
      } finally {
        commentBtn.disabled = false;
      }
    });
    commentsWrap.append(commentsList, commentForm);

    // Footer actions
    const footer = element("div", "workspace-detail-footer");
    if (task.status !== "completed") {
      const completeBtn = element("button", "workspace-button workspace-primary workspace-btn-sm", "✓ Mark complete");
      completeBtn.type = "button";
      completeBtn.addEventListener("click", () => updateField({ status: "completed" }, "Marked as completed."));
      footer.append(completeBtn);
    }
    const boardLink = element("a", "workspace-button workspace-secondary workspace-btn-sm", "Open in Team Tasks");
    boardLink.href = teamUrl(task.team._id, "tasks");
    footer.append(boardLink);
    if (task.sourceMessage) footer.append(sourceLink(task.team._id, task.sourceMessage));

    details.replaceChildren(badges, feedback, metaGrid, descBox, commentsWrap, footer);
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
      renderTaskDetail(task);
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

  function renderDirectoryCards(teams, query = "") {
    const list = get("workspace-team-list");
    const summary = get("workspace-directory-summary");
    const normalized = query.trim().toLowerCase();
    const filtered = normalized
      ? teams.filter((t) => `${t.name} ${t.description || ""}`.toLowerCase().includes(normalized))
      : teams;

    if (summary) {
      const totalMembers = teams.reduce((acc, t) => acc + (Number(t.members) || 0), 0);
      const teamWord = teams.length === 1 ? "team" : "teams";
      const memberWord = totalMembers === 1 ? "member" : "members";
      summary.textContent = teams.length
        ? `${teams.length} ${teamWord} · ${totalMembers} total ${memberWord}`
        : "No teams yet";
    }

    list.replaceChildren();
    for (const team of filtered) {
      const card = element("article", "workspace-directory-card");
      const top = element("div", "workspace-directory-top");
      const mark = element("span", "workspace-team-mark", teamInitials(team.name));
      mark.setAttribute("aria-hidden", "true");
      const titleWrap = element("div", "workspace-directory-title");
      const titleLink = element("a", "workspace-directory-link", team.name);
      titleLink.href = teamUrl(team.id);
      const members = team.members === 1 ? "1 member" : `${team.members} members`;
      const metaRow = element("div", "workspace-directory-meta");
      metaRow.append(
        element("span", "workspace-pill", team.canManage ? "Organiser" : "Member"),
        element("span", "workspace-directory-members", members),
      );
      titleWrap.append(titleLink, metaRow);
      top.append(mark, titleWrap);

      const desc = element(
        "p",
        "workspace-directory-desc",
        team.description || "Shared workspace for real-time team chat, tasks, and files."
      );

      const footer = element("div", "workspace-directory-actions");
      const chatLink = element("a", "workspace-button workspace-secondary workspace-btn-sm", "Chat");
      chatLink.href = teamUrl(team.id, "chat");
      const tasksLink = element("a", "workspace-button workspace-secondary workspace-btn-sm", "Tasks");
      tasksLink.href = teamUrl(team.id, "tasks");
      const peopleLink = element("a", "workspace-button workspace-secondary workspace-btn-sm", "People");
      peopleLink.href = teamUrl(team.id, "people");
      footer.append(chatLink, tasksLink, peopleLink);

      card.append(top, desc, footer);
      list.append(card);
    }

    if (!teams.length) {
      list.append(element("p", "workspace-empty workspace-panel", "Your teams will appear here once you create or join one."));
    } else if (!filtered.length) {
      list.append(element("p", "workspace-empty workspace-panel", `No teams match “${query.trim()}”.`));
    }
  }

  async function loadDirectory() {
    const list = get("workspace-team-list");
    const search = get("workspace-team-search");
    list.textContent = "Loading teams…";
    actions.discover?.();
    try {
      const teams = await loadTeams();
      if (currentSection !== "teams") return;
      renderDirectoryCards(teams, search?.value || "");
      if (search) {
        search.oninput = () => renderDirectoryCards(teams, search.value);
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

  function renderTaskBoard(container, tasks = [], options = {}) {
    if (!container) return;
    const canManage = Boolean(options.canManage);
    const listTasks = Array.isArray(tasks) ? [...tasks] : [];
    const columns = [
      ["todo", "To Do"],
      ["in_progress", "In Progress"],
      ["review", "Review"],
      ["completed", "Completed"],
    ];

    container.replaceChildren();

    // Build toolbar
    const toolbar = element("div", "workspace-board-toolbar");
    const leftControls = element("div", "workspace-board-controls");

    const viewSwitch = element("div", "workspace-board-view-switch");
    viewSwitch.setAttribute("role", "group");
    viewSwitch.setAttribute("aria-label", "Tasks view mode");
    const boardBtn = element("button", "workspace-view-pill", "Board");
    boardBtn.type = "button";
    const listBtn = element("button", "workspace-view-pill", "List");
    listBtn.type = "button";
    const syncViewPills = () => {
      boardBtn.setAttribute("aria-pressed", String(taskBoardState.view === "board"));
      listBtn.setAttribute("aria-pressed", String(taskBoardState.view === "list"));
    };
    boardBtn.addEventListener("click", () => {
      taskBoardState.view = "board";
      syncViewPills();
      renderBody();
    });
    listBtn.addEventListener("click", () => {
      taskBoardState.view = "list";
      syncViewPills();
      renderBody();
    });
    syncViewPills();
    viewSwitch.append(boardBtn, listBtn);

    const divider = element("span", "workspace-toolbar-divider");
    divider.setAttribute("aria-hidden", "true");

    // Assignee filter
    const assigneeSelect = element("select", "workspace-board-select");
    assigneeSelect.setAttribute("aria-label", "Filter by assignee");
    assigneeSelect.add(new Option("Filter by assignee", "all"));
    assigneeSelect.add(new Option("Unassigned", "unassigned"));
    const assigneeMap = new Map();
    for (const m of selectedTeam?.memberList || []) {
      if (m?.id) assigneeMap.set(String(m.id), m.name);
    }
    for (const t of listTasks) {
      if (t.assignedTo?._id) assigneeMap.set(String(t.assignedTo._id), personName(t.assignedTo));
    }
    for (const [id, name] of assigneeMap.entries()) {
      assigneeSelect.add(new Option(name, id));
    }
    assigneeSelect.value = [...assigneeSelect.options].some((o) => o.value === taskBoardState.assignee)
      ? taskBoardState.assignee
      : "all";
    assigneeSelect.addEventListener("change", () => {
      taskBoardState.assignee = assigneeSelect.value;
      renderBody();
    });

    // Priority filter
    const prioritySelect = element("select", "workspace-board-select");
    prioritySelect.setAttribute("aria-label", "Filter by priority");
    for (const [val, lbl] of [
      ["all", "Priority"],
      ["urgent", "Urgent"],
      ["high", "High"],
      ["medium", "Medium"],
      ["low", "Low"],
    ]) {
      prioritySelect.add(new Option(lbl, val));
    }
    prioritySelect.value = taskBoardState.priority;
    prioritySelect.addEventListener("change", () => {
      taskBoardState.priority = prioritySelect.value;
      renderBody();
    });

    // Due date filter
    const dueSelect = element("select", "workspace-board-select");
    dueSelect.setAttribute("aria-label", "Filter by due date");
    for (const [val, lbl] of [
      ["all", "Due date"],
      ["overdue", "Overdue"],
      ["today", "Due today"],
      ["upcoming", "Upcoming"],
      ["none", "No due date"],
    ]) {
      dueSelect.add(new Option(lbl, val));
    }
    dueSelect.value = taskBoardState.due;
    dueSelect.addEventListener("change", () => {
      taskBoardState.due = dueSelect.value;
      renderBody();
    });

    leftControls.append(viewSwitch, divider, assigneeSelect, prioritySelect, dueSelect);

    const rightControls = element("div", "workspace-board-right");
    const searchWrap = element("div", "workspace-board-search");
    searchWrap.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>`;
    const searchInput = document.createElement("input");
    searchInput.type = "search";
    searchInput.placeholder = "Filter tasks…";
    searchInput.setAttribute("aria-label", "Filter tasks");
    searchInput.value = taskBoardState.query;
    searchInput.addEventListener("input", () => {
      taskBoardState.query = searchInput.value;
      renderBody();
    });
    searchWrap.append(searchInput);

    const createBtn = element("button", "workspace-button workspace-primary workspace-board-create-btn", "+ Create task");
    createBtn.type = "button";
    createBtn.addEventListener("click", () => openQuickTaskDialog(selectedTeam?.id || "", "todo"));

    rightControls.append(searchWrap, createBtn);
    toolbar.append(leftControls, rightControls);

    const body = element("div", "workspace-board-body");
    container.append(toolbar, body);

    function filterTasks() {
      const todayKey = localDateKey(new Date());
      const q = taskBoardState.query.trim().toLowerCase();
      return listTasks.filter((task) => {
        if (taskBoardState.assignee === "unassigned" && task.assignedTo?._id) return false;
        if (
          taskBoardState.assignee !== "all" &&
          taskBoardState.assignee !== "unassigned" &&
          String(task.assignedTo?._id || "") !== taskBoardState.assignee
        ) {
          return false;
        }
        if (taskBoardState.priority !== "all" && (task.priority || "medium") !== taskBoardState.priority) {
          return false;
        }
        if (taskBoardState.due !== "all") {
          const day = task.dueDate && localDateKey(dueDay(task.dueDate));
          if (taskBoardState.due === "none" && day) return false;
          if (taskBoardState.due === "overdue" && (!day || day >= todayKey)) return false;
          if (taskBoardState.due === "today" && day !== todayKey) return false;
          if (taskBoardState.due === "upcoming" && (!day || day <= todayKey)) return false;
        }
        if (q) {
          const haystack = `${task.title || ""} ${task.description || ""}`.toLowerCase();
          if (!haystack.includes(q)) return false;
        }
        return true;
      });
    }

    async function moveTaskToStatus(taskId, targetStatus) {
      const task = listTasks.find((t) => String(t._id) === String(taskId));
      if (!task || task.status === targetStatus) return;
      const prevStatus = task.status;
      task.status = targetStatus;
      renderBody();
      try {
        await request(`/api/tasks/${task._id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: targetStatus }),
        });
      } catch {
        task.status = prevStatus;
        renderBody();
      }
    }

    function buildCardMenu(task, anchorWrap) {
      const existing = anchorWrap.querySelector(".workspace-card-popover");
      if (existing) {
        existing.remove();
        return;
      }
      document.querySelectorAll(".workspace-card-popover").forEach((m) => m.remove());
      const pop = element("div", "workspace-card-popover");
      const detailsOpt = element("button", "", "Open details");
      detailsOpt.type = "button";
      detailsOpt.addEventListener("click", (e) => {
        e.stopPropagation();
        pop.remove();
        openTask(task._id);
      });
      pop.append(detailsOpt);
      if (task.status !== "completed") {
        const doneOpt = element("button", "", "✓ Mark complete");
        doneOpt.type = "button";
        doneOpt.addEventListener("click", (e) => {
          e.stopPropagation();
          pop.remove();
          moveTaskToStatus(task._id, "completed");
        });
        pop.append(doneOpt);
      }
      if (canManage) {
        const editOpt = element("button", "", "Edit task");
        editOpt.type = "button";
        editOpt.addEventListener("click", (e) => {
          e.stopPropagation();
          pop.remove();
          window.editTask?.(task._id);
        });
        const delOpt = element("button", "is-danger", "Delete task");
        delOpt.type = "button";
        delOpt.addEventListener("click", (e) => {
          e.stopPropagation();
          pop.remove();
          window.deleteTask?.(task._id);
        });
        pop.append(editOpt, delOpt);
      }
      anchorWrap.append(pop);
    }

    function renderBoardView(filtered) {
      const board = element("div", "task-board");
      const todayKey = localDateKey(new Date());

      for (const [statusKey, label] of columns) {
        const columnTasks = filtered.filter((task) => task.status === statusKey);
        const col = element("div", "task-column");
        col.dataset.status = statusKey;

        col.addEventListener("dragover", (event) => {
          event.preventDefault();
          col.classList.add("is-drop-target");
        });
        col.addEventListener("dragleave", (event) => {
          if (!col.contains(event.relatedTarget)) col.classList.remove("is-drop-target");
        });
        col.addEventListener("drop", (event) => {
          event.preventDefault();
          col.classList.remove("is-drop-target");
          const draggedId = event.dataTransfer?.getData("text/plain");
          if (draggedId) moveTaskToStatus(draggedId, statusKey);
        });

        const colHeader = element("div", "task-column-header");
        colHeader.append(element("h3", "", `${label} (${columnTasks.length})`));

        const list = element("div", "task-list");

        if (!columnTasks.length) {
          const colEmpty = element("div", "workspace-col-empty");
          colEmpty.innerHTML = `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="9" y1="15" x2="15" y2="15"></line><line x1="9" y1="11" x2="13" y2="11"></line></svg>`;
          colEmpty.append(element("p", "", "Drag tasks here or use the add button below"));
          list.append(colEmpty);
        } else {
          for (const task of columnTasks) {
            const card = element("div", "task-card");
            card.dataset.taskId = task._id;
            card.draggable = true;
            card.addEventListener("dragstart", (event) => {
              event.dataTransfer?.setData("text/plain", String(task._id));
              card.classList.add("is-dragging");
            });
            card.addEventListener("dragend", () => card.classList.remove("is-dragging"));
            card.addEventListener("click", (event) => {
              if (event.target.closest("button")) return;
              openTask(task._id);
            });

            const header = element("div", "task-card-header");
            const titleEl = element("h4", "task-title", task.title);
            const menuWrap = element("div", "workspace-card-menu-wrap");
            const moreBtn = element("button", "workspace-card-more", "⋯");
            moreBtn.type = "button";
            moreBtn.setAttribute("aria-label", `Actions for ${task.title}`);
            moreBtn.addEventListener("click", (e) => {
              e.stopPropagation();
              buildCardMenu(task, menuWrap);
            });
            menuWrap.append(moreBtn);
            header.append(titleEl, menuWrap);
            card.append(header);

            const priority = String(task.priority || "medium").toLowerCase();
            const badgesRow = element("div", "workspace-card-chips");
            badgesRow.append(element("span", `task-priority priority-${priority}`, priority.charAt(0).toUpperCase() + priority.slice(1)));
            card.append(badgesRow);

            if (task.description) {
              card.append(element("p", "task-description", task.description));
            }

            if (task.dueDate) {
              const dueDayDate = dueDay(task.dueDate);
              const isOverdue = localDateKey(dueDayDate) < todayKey && task.status !== "completed";
              const dueEl = element("div", `task-due-date${isOverdue ? " is-overdue" : ""}`, `Due ${formatDate(dueDayDate)}`);
              card.append(dueEl);
            }

            const footer = element("div", "workspace-card-footer");
            const leftFoot = element("div", "workspace-card-foot-left");
            if (task.assignedTo) {
              const avatar = makeAvatarNode(task.assignedTo, "workspace-mini-avatar");
              avatar.title = personName(task.assignedTo);
              leftFoot.append(avatar);
            }
            if (task.status !== "completed") {
              const quickDone = element("button", "workspace-card-complete-pill", "○ Complete");
              quickDone.type = "button";
              quickDone.addEventListener("click", (e) => {
                e.stopPropagation();
                moveTaskToStatus(task._id, "completed");
              });
              leftFoot.append(quickDone);
            } else {
              leftFoot.append(element("span", "workspace-card-done-pill", "✓ Complete"));
            }

            const rightFoot = element("div", "workspace-card-foot-right");
            const commentCount = Array.isArray(task.comments) ? task.comments.length : 0;
            if (commentCount > 0) {
              rightFoot.append(element("span", "workspace-card-comments", `💬 ${commentCount}`));
            }
            footer.append(leftFoot, rightFoot);
            card.append(footer);

            list.append(card);
          }
        }

        const addColBtn = element("button", "workspace-col-add-btn", "+ Add task");
        addColBtn.type = "button";
        addColBtn.addEventListener("click", () => openQuickTaskDialog(selectedTeam?.id || "", statusKey));

        col.append(colHeader, list, addColBtn);
        board.append(col);
      }

      body.replaceChildren(board);
    }

    function renderListView(filtered) {
      const panel = element("div", "workspace-panel workspace-task-list-view");
      if (!filtered.length) {
        panel.append(element("p", "workspace-empty", "No tasks match the current filters."));
        body.replaceChildren(panel);
        return;
      }
      for (const task of filtered) {
        const row = element("div", "workspace-list-task-row");
        row.addEventListener("click", (e) => {
          if (e.target.closest("button, select")) return;
          openTask(task._id);
        });
        const pKey = String(task.priority || "medium").toLowerCase();
        const checkBtn = element("button", "workspace-focus-check");
        checkBtn.type = "button";
        checkBtn.setAttribute("aria-label", `Toggle ${task.title} complete`);
        if (task.status === "completed") checkBtn.classList.add("is-checked");
        checkBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          moveTaskToStatus(task._id, task.status === "completed" ? "todo" : "completed");
        });

        const titleWrap = element("div", "workspace-list-task-main");
        titleWrap.append(
          element("strong", "workspace-list-task-title", task.title),
          element("small", "workspace-list-task-meta", task.assignedTo ? `Assigned to ${personName(task.assignedTo)}` : "Unassigned"),
        );

        const right = element("div", "workspace-list-task-right");
        right.append(
          element("span", `workspace-badge workspace-badge-status status-${task.status || "todo"}`, statusLabel(task.status)),
          element("span", `workspace-badge workspace-badge-priority priority-${pKey}`, pKey.charAt(0).toUpperCase() + pKey.slice(1)),
        );
        if (task.dueDate) {
          right.append(element("span", "workspace-item-date", `Due ${formatDate(dueDay(task.dueDate))}`));
        }
        row.append(checkBtn, titleWrap, right);
        panel.append(row);
      }
      body.replaceChildren(panel);
    }

    function renderBody() {
      const filtered = filterTasks();
      if (taskBoardState.view === "list") renderListView(filtered);
      else renderBoardView(filtered);
    }

    renderBody();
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
      const selfId = document.body.dataset.userId || "";
      const dmAvailability = new Map((team.memberList || []).map((m) => [String(m.id), m.allowDirectMessages !== false]));
      for (const person of members) {
        const row = element("div", "workspace-person");
        const name = personName(person);
        const initials = name.split(" ").slice(0, 2).map((part) => part.charAt(0)).join("").toUpperCase();
        const baseRole = person._id === admin?._id ? "Team admin" : "Member";
        const metaParts = [baseRole];
        if (person.showOnlineStatus !== false) {
          const presenceText = formatPresence(person, "");
          if (presenceText) metaParts.push(presenceText);
        }
        if (person.profileHidden) metaParts.push("Private profile");
        const avatarNode = person.avatar && !person.profileHidden
          ? makeAvatarNode({ firstName: person.firstName, lastName: person.lastName, avatar: person.avatar }, "workspace-account-avatar")
          : element("span", "workspace-account-avatar", initials);
        row.append(
          avatarNode,
          element("strong", "", name),
          element("span", "workspace-person-role", metaParts.join(" · ")),
        );
        if (String(person._id) !== String(selfId)) {
          const canDm = dmAvailability.get(String(person._id)) !== false;
          if (canDm) {
            const msgBtn = element("a", "workspace-button workspace-secondary workspace-btn-sm", "Message");
            msgBtn.href = dmUrl(person._id);
            msgBtn.addEventListener("click", (event) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              navigate(msgBtn.href);
            });
            row.append(msgBtn);
          } else {
            row.append(element("span", "workspace-person-role", "DMs disabled"));
          }
        }
        list.append(row);
      }
      if (!members.length) list.append(element("p", "workspace-empty", "No members to show."));
    } catch (error) {
      if (isTeamPanel("people", team.id)) list.textContent = `Couldn’t load people. ${error.message}`;
    }
  }

  function updateTeamHeader(section) {
    teamHeader.hidden = !selectedTeam;
    sidebar.querySelectorAll("[data-channel-team-id]").forEach((link) => {
      link.classList.toggle("is-active", Boolean(selectedTeam && link.dataset.channelTeamId === selectedTeam.id));
    });
    sidebar.querySelectorAll("[data-dm-user-id]").forEach((link) => {
      link.classList.toggle("is-active", Boolean(selectedDmUser && link.dataset.dmUserId === selectedDmUser));
    });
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
    const dmUserId = params.get("user");
    selectedTeam = undefined;
    selectedDmUser = undefined;
    linkedMessage = undefined;
    if (view === "dm" && idPattern.test(dmUserId)) {
      selectedDmUser = dmUserId;
      openSection("chat");
      return;
    }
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
    switchConversation(selectedTeam?.id || "", message, selectedDmUser || "");
  }

  async function readDmChat(userId, render) {
    const version = ++chatRequest;
    chatStatus.replaceChildren();
    if (!userId) return;
    try {
      const data = await request(`/api/chat/dm/${userId}`);
      if (version !== chatRequest) return;
      render(data.messages || [], data.recipient);
      refreshInbox(true);
    } catch (error) {
      if (version !== chatRequest) return;
      render([], null);
      chatStatus.textContent = `Couldn’t load direct messages. ${error.message}`;
    }
  }

  function showDmToast(dm) {
    const existing = document.getElementById("workspace-reminder-toast");
    if (existing) existing.remove();
    const senderName = personName(dm.sender);
    const toast = element("div", "workspace-reminder-toast");
    toast.id = "workspace-reminder-toast";
    toast.setAttribute("role", "status");
    const copy = element("div", "workspace-reminder-toast-copy");
    copy.append(
      element("strong", "", `Direct message from ${senderName}`),
      element("span", "", dm.content || dm.fileName || "Sent an attachment"),
    );
    const openBtn = element("button", "workspace-button workspace-primary workspace-btn-sm", "Reply");
    openBtn.type = "button";
    openBtn.addEventListener("click", () => {
      toast.remove();
      navigate(dmUrl(dm.sender?._id));
    });
    const closeBtn = element("button", "workspace-close", "×");
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "Dismiss notification");
    closeBtn.addEventListener("click", () => toast.remove());
    toast.append(copy, openBtn, closeBtn);
    document.body.append(toast);
    setTimeout(() => toast.remove(), 10000);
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

  function showChatWelcome(teamSelected = false, dmRecipientName = "") {
    const panel = element("div", "chat-welcome");
    if (dmRecipientName) {
      panel.append(
        element("h3", "", `Direct message with ${dmRecipientName}`),
        element("p", "", "Send a private 1-on-1 message to start the conversation."),
      );
    } else {
      panel.append(
        element("h3", "", teamSelected ? "No messages yet" : "Team chat"),
        element("p", "", teamSelected ? "Write a message to start the conversation." : "Select a team or teammate to see messages."),
      );
    }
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

  function addMessageAction(node, message) {
    if (!idPattern.test(message._id)) return;
    node.id = `workspace-message-${message._id}`;
  }

  function avatarInitials(displayName) {
    const clean = String(displayName || "").trim();
    if (!clean) return "U";
    return clean.split(/\s+/).slice(0, 2).map((part) => part.charAt(0)).join("").toUpperCase() || "U";
  }

  function renderAvatarContent(node, avatarUrl, displayName) {
    if (!node) return;
    const alt = String(displayName || "User").trim() || "User";
    const initials = avatarInitials(alt);
    node.replaceChildren();
    if (avatarUrl) {
      const img = document.createElement("img");
      img.src = avatarUrl;
      img.alt = alt;
      img.addEventListener("error", () => {
        node.replaceChildren(document.createTextNode(initials));
      }, { once: true });
      node.append(img);
    } else if (node.id === "workspace-topbar-avatar") {
      const span = document.createElement("span");
      span.textContent = initials;
      node.append(span);
    } else {
      node.textContent = initials;
    }
  }

  function syncUserAvatar(avatarUrl, displayName) {
    const fallbackName = displayName || get("userName")?.textContent || "User";
    renderAvatarContent(get("workspace-topbar-avatar"), avatarUrl, fallbackName);
    renderAvatarContent(get("userAvatar"), avatarUrl, fallbackName);
    renderAvatarContent(document.querySelector("#settings-section .profile-avatar"), avatarUrl, fallbackName);
    const removeBtn = document.getElementById("settings-remove-avatar-btn");
    if (removeBtn) removeBtn.hidden = !avatarUrl;
  }

  function triggerAvatarUpload({ displayName, onSuccess } = {}) {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/png,image/jpeg,image/gif,image/webp";
    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      if (!file) return;
      if (!file.type.startsWith("image/")) {
        window.showNotification?.("Please choose a valid image file (PNG, JPG, GIF, or WebP).", "error");
        return;
      }
      if (file.size > 5 * 1024 * 1024) {
        window.showNotification?.("Image must be smaller than 5 MB.", "error");
        return;
      }
      const formData = new FormData();
      formData.append("avatar", file);
      try {
        const res = await fetch("/api/users/profile/avatar", {
          method: "PUT",
          credentials: "include",
          body: formData,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
          window.showNotification?.(data.message || "Failed to update profile picture.", "error");
          return;
        }
        const avatarUrl = data.data?.avatar || "";
        onSuccess?.(avatarUrl);
        syncUserAvatar(avatarUrl, displayName);
        window.showNotification?.("Profile picture updated!", "success");
      } catch {
        window.showNotification?.("Network error while uploading profile picture.", "error");
      }
    });
    input.click();
  }

  async function removeUserAvatar({ displayName, onSuccess } = {}) {
    try {
      const res = await fetch("/api/users/profile/avatar", {
        method: "DELETE",
        credentials: "include",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        window.showNotification?.(data.message || "Failed to remove profile picture.", "error");
        return;
      }
      onSuccess?.(null);
      syncUserAvatar(null, displayName);
      window.showNotification?.("Profile picture removed.", "success");
    } catch {
      window.showNotification?.("Network error while removing profile picture.", "error");
    }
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

    appendGroup("Reminders & Scheduled Events", data.reminders || [], (item) => {
      const isUnread = !data.seenAt || item.scheduledFor > data.seenAt;
      const by = item.user ? `Set by ${personName(item.user)}` : "Reminder";
      const scope = item.team?.name ? ` · ${item.team.name}` : "";
      const when = `Scheduled for ${formatEventDateTime(item.scheduledFor)}`;
      const desc = item.notes ? `${when} — ${item.notes}` : `${when} (${by}${scope})`;
      const row = element("article", "workspace-inbox-request");
      row.classList.toggle("workspace-inbox-unread", isUnread);
      const body = element("div", "workspace-inbox-request-copy");
      const heading = element("strong", "", `⏰ ${item.title}`);
      if (isUnread) heading.setAttribute("aria-label", `Unread reminder: ${item.title}`);
      body.append(heading, element("p", "", desc));
      const controls = element("div", "workspace-inbox-controls");
      if (item.team?._id) {
        const openBtn = element("a", "workspace-button workspace-primary workspace-btn-sm", "Open team");
        openBtn.href = teamUrl(item.team._id, "chat");
        openBtn.addEventListener("click", (e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          request(`/api/dashboard/events/${item._id}`, { method: "DELETE" })
            .then(() => refreshInbox(true))
            .catch(() => {});
          navigate(openBtn.href);
        });
        controls.append(openBtn);
      }
      const dismissBtn = element("button", "workspace-button workspace-secondary workspace-btn-sm", "Dismiss");
      dismissBtn.type = "button";
      dismissBtn.addEventListener("click", async () => {
        dismissBtn.disabled = true;
        try {
          await request(`/api/dashboard/events/${item._id}`, { method: "DELETE" });
          await refreshInbox(true);
        } catch {
          dismissBtn.disabled = false;
        }
      });
      controls.append(dismissBtn);
      row.append(body, controls);
      return row;
    });
    appendGroup("Direct messages", data.directMessages || [], (item) => {
      const content = item.content || item.fileName || "Attachment";
      const preview = content.length > 100 ? `${content.slice(0, 97)}…` : content;
      const senderLabel = personName(item.sender);
      const isDmUnread = !item.readAt && unread(item);
      const row = workItem("a", senderLabel, preview, formatDate(new Date(item.createdAt)), "mention");
      if (item.sender?._id) {
        row.href = dmUrl(item.sender._id);
        row.addEventListener("click", (event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          navigate(row.href);
        });
      }
      row.classList.toggle("workspace-inbox-unread", isDmUnread);
      if (isDmUnread) row.setAttribute("aria-label", `Unread direct message from ${senderLabel}: ${preview}`);
      return row;
    });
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
      const senderLabel = `${personName(item.sender)} · ${item.team.name}`;
      const row = workItem("a", senderLabel, preview, formatDate(new Date(item.createdAt)), "mention");
      row.href = teamUrl(item.team._id, "chat", item._id);
      row.addEventListener("click", (event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        navigate(row.href);
      });
      row.classList.toggle("workspace-inbox-unread", unread(item));
      if (unread(item)) row.setAttribute("aria-label", `Unread mention from ${senderLabel}: ${preview}`);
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
      const bellDot = get("workspace-topbar-bell-dot");
      if (bellDot) bellDot.hidden = !data.unread;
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

  async function renderSearchResults(query) {
    const container = get("workspace-search-results");
    if (!container) return;
    container.replaceChildren(element("p", "workspace-search-empty", "Searching…"));
    try {
      const { data } = await request(`/api/dashboard/search?q=${encodeURIComponent(query)}`);
      container.replaceChildren();
      const searchDialog = get("workspace-search-dialog");

      function addGroup(title, items, makeRow) {
        if (!items || !items.length) return;
        const sec = element("div", "workspace-search-group");
        sec.append(element("h3", "workspace-search-group-title", title));
        for (const item of items) sec.append(makeRow(item));
        container.append(sec);
      }

      addGroup("Tasks", data.tasks, (task) => {
        const btn = element("button", "workspace-search-item");
        btn.type = "button";
        btn.append(
          element("strong", "", task.title),
          element("span", "", `${task.team?.name || "Team"} · ${statusLabel(task.status)}`),
        );
        btn.addEventListener("click", () => {
          searchDialog.close();
          openTask(task._id);
        });
        return btn;
      });

      addGroup("Teams & Channels", data.teams, (team) => {
        const btn = element("button", "workspace-search-item");
        btn.type = "button";
        btn.append(
          element("strong", "", `# ${team.name}`),
          element("span", "", team.description || "Open team chat"),
        );
        btn.addEventListener("click", () => {
          searchDialog.close();
          navigate(teamUrl(team._id, "chat"));
        });
        return btn;
      });

      addGroup("Messages", data.messages, (msg) => {
        const btn = element("button", "workspace-search-item");
        btn.type = "button";
        const preview = msg.content?.trim() || "Message";
        btn.append(
          element("strong", "", preview.length > 80 ? `${preview.slice(0, 77)}…` : preview),
          element("span", "", `${personName(msg.sender)} in #${msg.team?.name || "team"}`),
        );
        btn.addEventListener("click", () => {
          searchDialog.close();
          if (msg.team?._id) navigate(teamUrl(msg.team._id, "chat", msg._id));
        });
        return btn;
      });

      addGroup("Shared Files", data.files, (file) => {
        const btn = element("button", "workspace-search-item");
        btn.type = "button";
        btn.append(
          element("strong", "", file.fileName || "Shared attachment"),
          element("span", "", `${personName(file.sender)} in #${file.team?.name || "team"}`),
        );
        btn.addEventListener("click", () => {
          searchDialog.close();
          if (file.team?._id) navigate(teamUrl(file.team._id, "chat", file._id));
        });
        return btn;
      });

      if (!container.childElementCount) {
        container.append(element("p", "workspace-search-empty", query ? `No matches for “${query}”.` : "Type to search tasks, channels, messages, or files."));
      }
    } catch (error) {
      container.replaceChildren(element("p", "workspace-search-empty", error.message));
    }
  }

  function openSearchDialog() {
    const searchDialog = get("workspace-search-dialog");
    const searchInput = get("workspace-search-input");
    if (!searchDialog || !searchInput) return;
    if (!searchDialog.open) searchDialog.showModal();
    searchInput.value = "";
    searchInput.focus();
    renderSearchResults("");
  }

  async function populateQuickTaskMembers(teamId) {
    const assigneeSelect = get("workspace-quick-task-assignee");
    if (!assigneeSelect) return;
    assigneeSelect.replaceChildren(new Option("Myself", ""));
    if (!teamId) return;
    try {
      const { data: { team } } = await request(`/api/teams/${teamId}`);
      const selfId = document.body.dataset.userId || "";
      for (const member of (team.members || []).filter(Boolean)) {
        if (String(member._id) === selfId) continue;
        assigneeSelect.add(new Option(personName(member), member._id));
      }
    } catch {
      // Fallback leaves Myself option available
    }
  }

  async function openQuickTaskDialog(preferredTeamId = "", preferredStatus = "todo") {
    const dialog = get("workspace-quick-task-dialog");
    const quickForm = get("workspace-quick-task-form");
    const teamSelect = get("workspace-quick-task-team");
    const statusInput = get("workspace-quick-task-status");
    const dueInput = get("workspace-quick-task-due");
    const errEl = get("workspace-quick-task-error");
    if (!dialog || !quickForm || !teamSelect) return;
    quickForm.reset();
    if (statusInput) {
      statusInput.value = ["todo", "in_progress", "review", "completed"].includes(preferredStatus)
        ? preferredStatus
        : "todo";
    }
    errEl.hidden = true;
    const todayStr = localDateKey(new Date());
    if (dueInput) {
      dueInput.min = todayStr;
      dueInput.value = todayStr;
    }
    const teams = latestTeams.length ? latestTeams : await loadTeams();
    teamSelect.replaceChildren();
    if (!teams.length) {
      errEl.textContent = "Join or create a team first before adding tasks.";
      errEl.hidden = false;
    } else {
      for (const t of teams) teamSelect.add(new Option(t.name, t.id));
      if (preferredTeamId && teams.some((t) => String(t.id) === String(preferredTeamId))) {
        teamSelect.value = preferredTeamId;
      }
      populateQuickTaskMembers(teamSelect.value);
    }
    if (!dialog.open) dialog.showModal();
    get("workspace-quick-task-title")?.focus();
  }

  async function openSharedFilesDialog() {
    const dialog = get("workspace-files-dialog");
    const list = get("workspace-files-list");
    if (!dialog || !list) return;
    list.replaceChildren(element("p", "workspace-empty", "Loading shared files…"));
    if (!dialog.open) dialog.showModal();
    try {
      const { data } = await request("/api/dashboard/files");
      list.replaceChildren();
      if (!data.files?.length) {
        list.append(element("p", "workspace-empty", "No files or images have been shared in your teams yet."));
        return;
      }
      for (const file of data.files) {
        const row = element("div", "workspace-file-row");
        const info = element("div", "workspace-file-info");
        info.append(
          element("strong", "", file.fileName || "Attachment"),
          element("small", "", `${file.team?.name || "Team"} · ${personName(file.sender)} · ${timeAgo(file.createdAt)}`),
        );
        const actionsWrap = element("div", "workspace-file-actions");
        const jumpBtn = element("button", "workspace-button workspace-secondary workspace-btn-sm", "View in chat");
        jumpBtn.type = "button";
        jumpBtn.addEventListener("click", () => {
          dialog.close();
          navigate(teamUrl(file.team._id, "chat", file._id));
        });
        actionsWrap.append(jumpBtn);
        if (file.fileUrl) {
          const openLink = element("a", "workspace-button workspace-primary workspace-btn-sm", "Open");
          openLink.href = file.fileUrl;
          openLink.target = "_blank";
          openLink.rel = "noopener noreferrer";
          actionsWrap.append(openLink);
        }
        row.append(info, actionsWrap);
        list.append(row);
      }
    } catch (error) {
      list.replaceChildren(element("p", "workspace-empty", `Couldn’t load files. ${error.message}`));
    }
  }

  function setEventMode(mode) {
    eventMode = mode === "timer" ? "timer" : "datetime";
    const dtPanel = get("workspace-event-datetime-fields");
    const timerPanel = get("workspace-event-timer-fields");
    if (dtPanel) dtPanel.hidden = eventMode !== "datetime";
    if (timerPanel) timerPanel.hidden = eventMode !== "timer";
    document.querySelectorAll("[data-event-mode]").forEach((tab) => {
      const active = tab.dataset.eventMode === eventMode;
      tab.classList.toggle("is-active", active);
      tab.setAttribute("aria-selected", String(active));
    });
  }

  function renderExistingEventsInDialog() {
    const list = get("workspace-event-existing-list");
    if (!list) return;
    list.replaceChildren();
    if (!latestEvents.length) {
      list.hidden = true;
      return;
    }
    list.hidden = false;
    list.append(element("p", "workspace-event-existing-title", "Upcoming scheduled reminders"));
    for (const ev of latestEvents.slice(0, 5)) {
      const row = element("div", "workspace-event-existing-row");
      const info = element("div", "workspace-event-existing-info");
      info.append(
        element("strong", "", ev.title),
        element("small", "", `${formatEventDateTime(ev.scheduledFor)}${ev.team?.name ? ` · ${ev.team.name}` : ""}`),
      );
      const delBtn = element("button", "workspace-button workspace-secondary workspace-btn-sm", "Cancel");
      delBtn.type = "button";
      delBtn.addEventListener("click", async () => {
        delBtn.disabled = true;
        try {
          await request(`/api/dashboard/events/${ev._id}`, { method: "DELETE" });
          await loadScheduledEvents();
          renderExistingEventsInDialog();
        } catch {
          delBtn.disabled = false;
        }
      });
      row.append(info, delBtn);
      list.append(row);
    }
  }

  function toDatetimeLocalValue(date) {
    const pad = (n) => String(n).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  async function openEventDialog() {
    const dialog = get("workspace-event-dialog");
    const formEl = get("workspace-event-form");
    const titleInput = get("workspace-event-title");
    const dtInput = get("workspace-event-datetime");
    const teamSelect = get("workspace-event-team");
    const errEl = get("workspace-event-error");
    if (!dialog || !formEl || !titleInput) return;

    formEl.reset();
    if (errEl) errEl.hidden = true;
    setEventMode("datetime");

    const nowPlus30 = new Date(Date.now() + 30 * 60000);
    if (dtInput) {
      dtInput.min = toDatetimeLocalValue(new Date());
      dtInput.value = toDatetimeLocalValue(nowPlus30);
    }

    if (teamSelect) {
      teamSelect.replaceChildren(new Option("Only me (personal)", ""));
      const teams = latestTeams.length ? latestTeams : await loadTeams().catch(() => []);
      for (const t of teams) {
        teamSelect.add(new Option(`Team: ${t.name} (Inbox & team chat)`, t.id));
      }
    }

    renderExistingEventsInDialog();
    if (!dialog.open) dialog.showModal();
    titleInput.focus();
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
      get("workspace-topbar-bell"),
      get("workspace-topbar-avatar"),
      ...teamTabs,
    ].filter(Boolean);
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
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        openSearchDialog();
        return;
      }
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

    get("workspace-search-trigger")?.addEventListener("click", openSearchDialog);
    get("workspace-search-close")?.addEventListener("click", () => get("workspace-search-dialog")?.close());
    get("workspace-search-input")?.addEventListener("input", (event) => {
      clearTimeout(searchTimer);
      const val = event.target.value.trim();
      searchTimer = setTimeout(() => renderSearchResults(val), 180);
    });

    get("workspace-add-task-trigger")?.addEventListener("click", () => openQuickTaskDialog());
    document.addEventListener("click", (event) => {
      if (!event.target.closest(".workspace-card-menu-wrap")) {
        document.querySelectorAll(".workspace-card-popover").forEach((m) => m.remove());
      }
    });
    get("workspace-quick-task-team")?.addEventListener("change", (event) => {
      populateQuickTaskMembers(event.target.value);
    });
    get("workspace-quick-task-dialog")?.querySelectorAll("[data-quick-task-cancel]").forEach((btn) => {
      btn.addEventListener("click", () => get("workspace-quick-task-dialog")?.close());
    });
    get("workspace-quick-task-form")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const quickForm = event.target;
      const errEl = get("workspace-quick-task-error");
      const values = new FormData(quickForm);
      const team = values.get("team");
      const title = String(values.get("title") || "").trim();
      if (!team || title.length < 3) return;
      const selfId = document.body.dataset.userId || "";
      const payload = {
        title,
        team,
        priority: values.get("priority") || "medium",
        status: values.get("status") || "todo",
        assignedTo: values.get("assignedTo") || selfId || undefined,
      };
      if (values.get("dueDate")) payload.dueDate = values.get("dueDate");
      errEl.hidden = true;
      const submitBtn = quickForm.querySelector('[type="submit"]');
      if (submitBtn) submitBtn.disabled = true;
      try {
        await request("/api/tasks", jsonPost(payload));
        get("workspace-quick-task-dialog")?.close();
        if (currentSection === "my-work") loadWork();
        if (currentSection === "tasks") (window.loadTasks || window.loadTasksData)?.();
      } catch (err) {
        errEl.textContent = err.message;
        errEl.hidden = false;
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });

    get("workspace-shared-files-btn")?.addEventListener("click", openSharedFilesDialog);

    get("workspace-add-event-btn")?.addEventListener("click", () => openEventDialog());
    document.querySelectorAll("[data-event-mode]").forEach((tab) => {
      tab.addEventListener("click", () => setEventMode(tab.dataset.eventMode));
    });
    document.querySelectorAll("[data-timer-mins]").forEach((chip) => {
      chip.addEventListener("click", () => {
        const minsInput = get("workspace-event-timer-minutes");
        if (minsInput) minsInput.value = chip.dataset.timerMins;
      });
    });
    get("workspace-event-dialog")?.querySelectorAll("[data-event-cancel]").forEach((btn) => {
      btn.addEventListener("click", () => get("workspace-event-dialog")?.close());
    });
    get("workspace-event-form")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const formEl = event.target;
      const errEl = get("workspace-event-error");
      const values = new FormData(formEl);
      const title = String(values.get("title") || "").trim();
      const notes = String(values.get("notes") || "").trim();
      const team = String(values.get("team") || "").trim() || null;
      const payload = { title, notes, team, mode: eventMode };

      if (eventMode === "timer") {
        payload.timerMinutes = Number(values.get("timerMinutes"));
      } else {
        const rawDt = String(values.get("scheduledFor") || "").trim();
        if (!rawDt) {
          if (errEl) {
            errEl.textContent = "Choose a date and time.";
            errEl.hidden = false;
          }
          return;
        }
        const parsedMs = new Date(rawDt).getTime();
        if (!Number.isFinite(parsedMs) || parsedMs <= Date.now()) {
          if (errEl) {
            errEl.textContent = "Choose a future date and time.";
            errEl.hidden = false;
          }
          return;
        }
        payload.scheduledFor = new Date(parsedMs).toISOString();
      }

      if (errEl) errEl.hidden = true;
      const submitBtn = formEl.querySelector('[type="submit"]');
      if (submitBtn) submitBtn.disabled = true;
      try {
        await request("/api/dashboard/events", jsonPost(payload));
        get("workspace-event-dialog")?.close();
        await loadScheduledEvents();
      } catch (err) {
        if (errEl) {
          errEl.textContent = err.message;
          errEl.hidden = false;
        }
      } finally {
        if (submitBtn) submitBtn.disabled = false;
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
    loadTeams().then(renderSidebarChannelsAndDMs).catch(() => {});
    resolveLocation();
    refreshInbox();
    loadScheduledEvents();
  }

  function sectionChanged(section) {
    currentSection = section;
    updateTeamHeader(section);
    const activeSection = ["chat", "tasks", "people"].includes(section) ? "teams" : section;
    for (const link of sidebar.querySelectorAll("[data-section]")) {
      const active = link.dataset.section === activeSection && !selectedTeam;
      link.classList.toggle("active", active);
      if (active) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
    if (section === "my-work") loadWork();
  }

  function formatPresence(person, hiddenLabel = "Direct message") {
    if (!person || person.showOnlineStatus === false) return hiddenLabel;
    if (person.online) return "Online";
    if (!person.lastSeen) return "Offline";
    const seenAt = new Date(person.lastSeen);
    if (Number.isNaN(seenAt.getTime())) return "Offline";
    const diffMs = Math.max(0, Date.now() - seenAt.getTime());
    const diffMins = Math.floor(diffMs / 60000);
    if (diffMins < 1) return "Last seen just now";
    if (diffMins < 60) return `Last seen ${diffMins}m ago`;
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const yesterdayStart = todayStart - 86400000;
    const timeLabel = seenAt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    if (seenAt.getTime() >= todayStart) return `Last seen today at ${timeLabel}`;
    if (seenAt.getTime() >= yesterdayStart) return `Last seen yesterday at ${timeLabel}`;
    const dateLabel = seenAt.toLocaleDateString([], { month: "short", day: "numeric" });
    return `Last seen ${dateLabel}, ${timeLabel}`;
  }

  function applyDmComposerState(recipient) {
    const input = get("messageInput");
    const sendBtn = get("sendButton");
    const attachBtn = get("attachFileBtn");
    if (!recipient) return;
    if (recipient.canMessage === false) {
      const reason = recipient.blockedReason || "Direct messages are disabled.";
      if (input) {
        input.disabled = true;
        input.value = "";
        input.placeholder = reason;
      }
      if (sendBtn) sendBtn.disabled = true;
      if (attachBtn) attachBtn.disabled = true;
      chatStatus.textContent = reason;
    } else {
      if (input) {
        input.disabled = false;
        input.placeholder = `Message ${recipient.name} directly…`;
      }
      if (sendBtn) sendBtn.disabled = false;
      if (attachBtn) attachBtn.disabled = false;
      chatStatus.replaceChildren();
    }
  }

  function renderPreferenceGroupsHTML(settings = {}) {
    const notif = settings.notifications || {};
    const privacy = settings.privacy || {};
    const checked = (val, def = true) => ((val ?? def) ? "checked" : "");
    return `
      <div class="settings-group">
        <h4><i class="fas fa-bell"></i> Notifications</h4>
        <div class="setting-item">
          <label class="setting-label">
            <input type="checkbox" id="pref-emailNotifications" data-pref-group="notifications" data-pref-key="emailNotifications" ${checked(notif.emailNotifications, true)}>
            <div class="toggle-switch"></div>
            <div>
              <div>Email notifications</div>
              <div class="setting-description">Receive email notifications for important updates</div>
            </div>
          </label>
        </div>
        <div class="setting-item">
          <label class="setting-label">
            <input type="checkbox" id="pref-taskDeadlineReminders" data-pref-group="notifications" data-pref-key="taskDeadlineReminders" ${checked(notif.taskDeadlineReminders, true)}>
            <div class="toggle-switch"></div>
            <div>
              <div>Task deadline reminders</div>
              <div class="setting-description">Get notified when task deadlines are approaching</div>
            </div>
          </label>
        </div>
        <div class="setting-item">
          <label class="setting-label">
            <input type="checkbox" id="pref-teamInvitationAlerts" data-pref-group="notifications" data-pref-key="teamInvitationAlerts" ${checked(notif.teamInvitationAlerts, true)}>
            <div class="toggle-switch"></div>
            <div>
              <div>Team invitation alerts</div>
              <div class="setting-description">Receive notifications for team invitations</div>
            </div>
          </label>
        </div>
      </div>

      <div class="settings-group">
        <h4><i class="fas fa-shield-alt"></i> Privacy</h4>
        <div class="setting-item">
          <label class="setting-label">
            <input type="checkbox" id="pref-showOnlineStatus" data-pref-group="privacy" data-pref-key="showOnlineStatus" ${checked(privacy.showOnlineStatus, true)}>
            <div class="toggle-switch"></div>
            <div>
              <div>Show online status</div>
              <div class="setting-description">Let team members see when you're online</div>
            </div>
          </label>
        </div>
        <div class="setting-item">
          <label class="setting-label">
            <input type="checkbox" id="pref-allowDirectMessages" data-pref-group="privacy" data-pref-key="allowDirectMessages" ${checked(privacy.allowDirectMessages, true)}>
            <div class="toggle-switch"></div>
            <div>
              <div>Allow direct messages</div>
              <div class="setting-description">Allow any team member to send you direct messages</div>
            </div>
          </label>
        </div>
        <div class="setting-item">
          <label class="setting-label">
            <input type="checkbox" id="pref-profileVisibility" data-pref-group="privacy" data-pref-key="profileVisibility" ${checked(privacy.profileVisibility, true)}>
            <div class="toggle-switch"></div>
            <div>
              <div>Profile visibility</div>
              <div class="setting-description">Make your profile visible to other team members</div>
            </div>
          </label>
        </div>
      </div>`;
  }

  function bindPreferenceToggles(container, currentUserRef) {
    if (!container) return;
    const inputs = container.querySelectorAll("[data-pref-group][data-pref-key]");
    for (const input of inputs) {
      input.addEventListener("change", async () => {
        const group = input.dataset.prefGroup;
        const key = input.dataset.prefKey;
        const nextVal = input.checked;
        input.disabled = true;
        try {
          const res = await fetch("/api/users/profile/preferences", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            body: JSON.stringify({ [group]: { [key]: nextVal } }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data.success) {
            throw new Error(data.message || "Failed to save preference");
          }
          const targetUser = currentUserRef?.data || currentUserRef;
          if (targetUser) targetUser.settings = data.data?.settings;
          window.showNotification?.("Preference updated", "success");
          loadTeams().then(renderSidebarChannelsAndDMs).catch(() => {});
          refreshInbox(true).catch(() => {});
          if (currentSection === "people") loadPeople();
        } catch (err) {
          input.checked = !nextVal;
          window.showNotification?.(err.message || "Failed to save preference", "error");
        } finally {
          input.disabled = false;
        }
      });
    }
  }

  window.workspace = {
    start, sectionChanged, activateChat, openChat: openTeam, openTeam, openDirectory, activeTeam,
    activeDmUser: () => selectedDmUser, dmUrl, readDmChat, showDmToast, openQuickTaskDialog,
    isTeamPanel, loadDirectory, readTeamTasks, renderTaskBoard, loadPeople, readChat, showChatWelcome,
    addMessageAction, openTask, sourceLink, statusLabel, refreshInbox,
    syncUserAvatar, triggerAvatarUpload, removeUserAvatar,
    formatPresence, applyDmComposerState, renderPreferenceGroupsHTML, bindPreferenceToggles,
  };
})();
