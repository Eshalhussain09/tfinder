(() => {
  const appEl = document.getElementById("app");
  const modalRoot = document.getElementById("modal-root");
  const toastRoot = document.getElementById("toast-root");

  const state = {
    user: null,
    screen: "login",
    history: [],
    authMode: "login", // login | signup | forgot | visitor | visitor_sent
    authRole: "student",
    authCampus: "FAST-NUCES (Chiniot-Faisalabad)",
    // Student
    followed: [],
    searchQuery: "",
    searchDept: "All",
    searchResults: [],
    selectedFaculty: null,
    requestSlot: "",
    requestReason: "Assignment help",
    requestDesc: "",
    meetings: [],
    meetingSegment: "Requested", // Requested | Scheduled | Past
    // Faculty
    facHome: null,
    facReqTab: "Pending", // Pending | Accepted | Visitor
    facSchedule: { slots: [], post_lecture_reminder: true, office_hours: "" },
    facDayFilter: "All",
    facTasks: [],
    statusDraft: null,
    // TA
    taHome: null,
    taFilter: "All", // All | Not completed | Done
    selectedTask: null,
    // Shared
    conversations: [],
    msgQuery: "",
    activePeerId: null,
    thread: null,
    notifications: [],
    loading: false,
    errorMsg: "",
  };

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
      ...opts,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && url !== "/api/auth/login") {
      state.user = null;
      state.screen = "login";
      toast(data.error || "Session expired. Please log in again.", "error");
      render();
      throw new Error("Unauthorized");
    }
    if (!res.ok) {
      throw new Error(data.error || "Something went wrong. Please try again.");
    }
    return data;
  }

  function toast(msg, type = "info", actionLabel = null, onAction = null, duration = 4500) {
    const el = document.createElement("div");
    el.className = `toast ${type === "error" ? "error" : ""}`;
    el.innerHTML = `<span>${esc(msg)}</span>`;
    if (actionLabel && onAction) {
      const btn = document.createElement("button");
      btn.className = "toast-action";
      btn.textContent = actionLabel;
      btn.onclick = () => {
        el.remove();
        onAction();
      };
      el.appendChild(btn);
    }
    toastRoot.appendChild(el);
    setTimeout(() => {
      if (el.parentNode) el.remove();
    }, duration);
  }

  function openModal(html, centered = true) {
    modalRoot.className = `modal-root ${centered ? "center" : ""}`;
    modalRoot.innerHTML = `<div class="modal-card">${html}</div>`;
    modalRoot.onclick = (e) => {
      if (e.target === modalRoot) closeModal();
    };
  }

  function closeModal() {
    modalRoot.className = "modal-root hidden";
    modalRoot.innerHTML = "";
  }

  function statusBadge(status) {
    const s = (status || "").toLowerCase();
    if (s === "available" || s === "accepted" || s === "done") {
      return `<span class="status-pill status-available"><span class="material-symbols-rounded">check_circle</span>${esc(status)}</span>`;
    }
    if (s === "in class" || s === "in meeting" || s === "busy" || s === "pending" || s === "in progress" || s === "suggested time" || s === "not completed") {
      const icon = s === "suggested time" ? "schedule_send" : "schedule";
      return `<span class="status-pill status-busy"><span class="material-symbols-rounded">${icon}</span>${esc(status)}</span>`;
    }
    if (s === "away" || s === "declined") {
      return `<span class="status-pill status-away"><span class="material-symbols-rounded">cancel</span>${esc(status)}</span>`;
    }
    return `<span class="status-pill status-neutral"><span class="material-symbols-rounded">info</span>${esc(status || "Not Specified")}</span>`;
  }

  function avatarHtml(initials, avatarData, lg = false) {
    const cls = lg ? "avatar lg" : "avatar";
    if (avatarData) {
      return `<div class="${cls}"><img src="${esc(avatarData)}" alt="${esc(initials)}" /></div>`;
    }
    return `<div class="${cls}">${esc(initials || "TF")}</div>`;
  }

  function navigate(screen, push = true) {
    if (push && state.screen !== screen) {
      state.history.push(state.screen);
    }
    state.screen = screen;
    state.errorMsg = "";
    render();
    loadScreenData(screen);
  }

  function goBack() {
    if (state.screen === "fac_status" && state.statusDraft && state.statusDraft.dirty) {
      openModal(`
        <h2 class="h2">Discard status changes?</h2>
        <p class="caption" style="font-size:15px">Your unsaved edits to your availability status and return time will be lost.</p>
        <div class="btn-row">
          <button class="btn btn-secondary" id="keep-edit">Keep Editing</button>
          <button class="btn btn-danger" id="discard-edit">Discard</button>
        </div>
      `);
      document.getElementById("keep-edit").onclick = closeModal;
      document.getElementById("discard-edit").onclick = () => {
        closeModal();
        state.statusDraft = null;
        const prev = state.history.pop() || "fac_home";
        navigate(prev, false);
      };
      return;
    }
    const prev = state.history.pop();
    if (prev) {
      navigate(prev, false);
    } else {
      navigate(defaultHomeForRole(), false);
    }
  }

  function defaultHomeForRole() {
    if (!state.user) return "login";
    if (state.user.active_role === "faculty") return "fac_home";
    if (state.user.active_role === "ta") return "ta_home";
    return "stu_home";
  }

  async function refreshMe() {
    try {
      const res = await api("/api/auth/me");
      if (res.authenticated) {
        state.user = res.user;
      } else {
        state.user = null;
      }
    } catch {
      state.user = null;
    }
  }

  async function loadScreenData(screen) {
    try {
      state.loading = true;
      state.errorMsg = "";
      if (screen === "stu_home") {
        renderBodyOnly();
        const data = await api("/api/student/home");
        state.followed = data.followed || [];
      } else if (screen === "stu_search") {
        const q = encodeURIComponent(state.searchQuery);
        const dept = encodeURIComponent(state.searchDept === "All" ? "" : state.searchDept);
        const data = await api(`/api/faculty/search?q=${q}&dept=${dept}`);
        state.searchResults = data.results || [];
      } else if (screen === "stu_meetings") {
        const data = await api("/api/student/meetings");
        state.meetings = data.meetings || [];
      } else if (screen === "fac_home" || screen === "fac_requests") {
        const data = await api("/api/faculty/home");
        state.facHome = data;
      } else if (screen === "fac_schedule") {
        const data = await api("/api/faculty/schedule");
        state.facSchedule = data;
      } else if (screen === "fac_more") {
        const [homeData, taskData] = await Promise.all([
          api("/api/faculty/home"),
          api("/api/faculty/tasks"),
        ]);
        state.facHome = homeData;
        state.facTasks = taskData.tasks || [];
      } else if (screen === "ta_home" || screen === "ta_tasks") {
        const data = await api("/api/ta/home");
        state.taHome = data;
        if (state.selectedTask) {
          const fresh = (data.tasks || []).find((t) => t.id === state.selectedTask.id);
          if (fresh) state.selectedTask = fresh;
        }
      } else if (screen === "messages") {
        const data = await api("/api/messages");
        state.conversations = data.conversations || [];
      } else if (screen === "chat" && state.activePeerId) {
        const data = await api(`/api/messages/${state.activePeerId}`);
        state.thread = data;
        await refreshMe();
      } else if (screen === "notifications") {
        const data = await api("/api/notifications");
        state.notifications = data.notifications || [];
      } else if (screen === "profile") {
        await refreshMe();
      }
    } catch (err) {
      state.errorMsg = err.message || "Failed to load data.";
    } finally {
      state.loading = false;
      render();
    }
  }

  function renderBodyOnly() {
    if (state.screen === "stu_home" && state.loading) {
      render();
    }
  }

  // ---------------- HEADER & BOTTOM NAV ----------------
  function renderHeader(title, { showBack = false, rightRoleSwitch = false } = {}) {
    const unreadNotifs = state.user?.unread_notifs || 0;
    const roleLabel = state.user ? state.user.active_role.toUpperCase() : "";
    return `
      <header class="app-header">
        <div class="header-left">
          ${showBack
            ? `<button class="icon-btn" id="hdr-back" aria-label="Go back"><span class="material-symbols-rounded">arrow_back</span></button><h1 class="header-title">${esc(title)}</h1>`
            : `<img class="brand-logo" src="/static/logo-mark.svg" alt="" width="30" height="30" /><span class="brand-mark">TFinder</span><span class="role-pill">${esc(roleLabel)}</span>`}
        </div>
        <div class="header-actions">
          ${rightRoleSwitch && (state.user?.can_switch_ta || state.user?.role === "ta") ? `
            <button class="switch-pill-btn" id="hdr-switch-role" title="Switch workspace">
              <span class="material-symbols-rounded" style="font-size:18px">swap_horiz</span>
              ${state.user.active_role === "ta" ? "Student" : "TA"}
            </button>
          ` : ""}
          <button class="icon-btn" id="hdr-bell" aria-label="Notifications">
            <span class="material-symbols-rounded">notifications</span>
            ${unreadNotifs > 0 ? `<span class="badge-dot">${unreadNotifs}</span>` : ""}
          </button>
        </div>
      </header>
    `;
  }

  function renderBottomNav() {
    if (!state.user) return "";
    const r = state.user.active_role;
    const unreadMsgs = state.user.unread_msgs || 0;
    let items = [];
    if (r === "faculty") {
      const pendingBadge = (state.facHome?.requests || []).filter((req) => req.status === "Pending").length;
      items = [
        { id: "fac_home", icon: "home", label: "Home" },
        { id: "fac_requests", icon: "inbox", label: "Requests", badge: pendingBadge },
        { id: "fac_schedule", icon: "calendar_month", label: "Schedule" },
        { id: "messages", icon: "chat_bubble", label: "Messages", badge: unreadMsgs },
        { id: "fac_more", icon: "tune", label: "More" },
      ];
    } else if (r === "ta") {
      items = [
        { id: "ta_home", icon: "home", label: "Home" },
        { id: "ta_tasks", icon: "task_alt", label: "Tasks" },
        { id: "stu_meetings", icon: "event", label: "Meetings" },
        { id: "messages", icon: "chat_bubble", label: "Messages", badge: unreadMsgs },
        { id: "profile", icon: "person", label: "Profile" },
      ];
    } else {
      items = [
        { id: "stu_home", icon: "home", label: "Home" },
        { id: "stu_search", icon: "search", label: "Search" },
        { id: "stu_meetings", icon: "event", label: "Meetings" },
        { id: "messages", icon: "chat_bubble", label: "Messages", badge: unreadMsgs },
        { id: "profile", icon: "person", label: "Profile" },
      ];
    }
    return `
      <nav class="bottom-nav" aria-label="Primary navigation">
        ${items.map((it) => {
          const active = state.screen === it.id;
          return `
            <button class="nav-item ${active ? "active" : ""}" data-nav="${it.id}">
              <span class="nav-pill"><span class="material-symbols-rounded ${active ? "filled" : ""}">${it.icon}</span></span>
              <span>${esc(it.label)}</span>
              ${it.badge ? `<span class="nav-badge">${it.badge}</span>` : ""}
            </button>
          `;
        }).join("")}
      </nav>
    `;
  }

  // ---------------- AUTH SCREENS (S-00) ----------------
  function renderAuth() {
    if (state.authMode === "visitor") {
      return `
        <header class="app-header">
          <div class="header-left">
            <button class="icon-btn" id="auth-back-login"><span class="material-symbols-rounded">arrow_back</span></button>
            <h1 class="header-title">Visitor Contact Request</h1>
          </div>
        </header>
        <main class="main-content">
          <p class="caption" style="font-size:15px">Outside parents, alumni, or guests can send a contact inquiry to faculty accepting visitors.</p>
          <div class="card">
            <div class="field"><label class="field-label">Your Full Name</label><input class="input" id="v-name" placeholder="e.g., Tariq Mahmood" /></div>
            <div class="field"><label class="field-label">Email or Phone</label><input class="input" id="v-contact" placeholder="e.g., 0300-1234567" /></div>
            <div class="field"><label class="field-label">Faculty Member</label><select class="select" id="v-fac"><option value="">Loading faculty…</option></select></div>
            <div class="field"><label class="field-label">Reason for Contact</label><textarea class="textarea" id="v-reason" placeholder="Briefly describe the purpose of your visit"></textarea></div>
            <div id="v-err"></div>
            <button class="btn btn-primary btn-full" id="v-submit">Send Visitor Request</button>
            <button class="btn btn-secondary btn-full" id="v-cancel">Cancel</button>
          </div>
        </main>
      `;
    }

    if (state.authMode === "visitor_sent") {
      return `
        <main class="main-content" style="justify-content:center">
          <div class="empty-state">
            <div class="empty-icon" style="background:var(--avail-bg);color:var(--avail-fg)">
              <span class="material-symbols-rounded">check_circle</span>
            </div>
            <h1 class="h1">Visitor Request Sent</h1>
            <p class="caption" style="font-size:15px">Your inquiry has been delivered to <strong>${esc(state.visitorFacultyName || "the faculty member")}</strong>.</p>
            <button class="btn btn-primary btn-full" id="v-done-login">Back to Login</button>
          </div>
        </main>
      `;
    }

    if (state.authMode === "forgot") {
      return `
        <header class="app-header">
          <div class="header-left">
            <button class="icon-btn" id="auth-back-login"><span class="material-symbols-rounded">arrow_back</span></button>
            <h1 class="header-title">Reset Password</h1>
          </div>
        </header>
        <main class="main-content">
          <form class="card" id="fp-form" novalidate>
            <p class="caption" style="font-size:15px">Enter your university email and we'll send you a 6-digit code to reset your password.</p>
            <div class="field">
              <label class="field-label" for="fp-email">University Email</label>
              <input class="input" id="fp-email" type="email" autocomplete="username" placeholder="name@cfd.nu.edu.pk" value="${esc(state.fpEmail || "")}" />
            </div>
            <div id="fp-step2" class="${state.fpCodeSent ? "" : "hidden"}" style="display:${state.fpCodeSent ? "flex" : "none"};flex-direction:column;gap:12px">
              <div class="alert-banner alert-info"><span class="material-symbols-rounded">mark_email_read</span><span>If <strong>${esc(state.fpEmail || "")}</strong> has a TFinder account, we've emailed a 6-digit code. It expires in 15 minutes.</span></div>
              <div class="field"><label class="field-label" for="fp-code">Reset Code</label><input class="input" id="fp-code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="6-digit code" /></div>
              <div class="field">
                <label class="field-label" for="fp-pass">New password</label>
                <div class="input-wrap">
                  <input class="input" id="fp-pass" type="password" autocomplete="new-password" placeholder="8+ characters, with a letter and a number" style="padding-right:46px" />
                  <button type="button" class="input-eye" data-toggle-pass="fp-pass" aria-label="Show password"><span class="material-symbols-rounded">visibility</span></button>
                </div>
              </div>
              <button type="submit" class="btn btn-primary btn-full" id="fp-reset-btn">Update Password</button>
            </div>
            <div id="fp-err"></div>
            ${!state.fpCodeSent ? `<button type="submit" class="btn btn-primary btn-full" id="fp-send-btn">Email me a code</button>` : ""}
          </form>
        </main>
      `;
    }

    if (state.authMode === "signup") {
      const campuses = [
        "FAST-NUCES (Chiniot-Faisalabad)",
        "FAST-NUCES (Lahore)",
        "FAST-NUCES (Islamabad)",
        "FAST-NUCES (Karachi)",
      ];
      return `
        <header class="app-header">
          <div class="header-left">
            <button class="icon-btn" id="auth-back-login"><span class="material-symbols-rounded">arrow_back</span></button>
            <h1 class="header-title">Create Account</h1>
          </div>
        </header>
        <main class="main-content">
          <form class="card" id="su-form" novalidate>
            <div class="field">
              <label class="field-label">Role</label>
              <div class="segmented">
                ${["student", "faculty", "ta"].map((r) => `
                  <button type="button" class="seg-btn ${state.authRole === r ? "active" : ""}" data-auth-role="${r}">${r === "ta" ? "TA" : r[0].toUpperCase() + r.slice(1)}</button>
                `).join("")}
              </div>
            </div>
            <div class="field"><label class="field-label" for="su-uni">Campus</label>
              <select class="select" id="su-uni">
                ${campuses.map((c) => `<option ${state.authCampus === c ? "selected" : ""}>${esc(c)}</option>`).join("")}
              </select>
            </div>
            <div class="field"><label class="field-label" for="su-name">Full Name</label><input class="input" id="su-name" autocomplete="name" placeholder="Your full name" /></div>
            <div class="field"><label class="field-label" for="su-id">Roll Number / Faculty ID</label><input class="input" id="su-id" placeholder="e.g., 24F-0597 or FAC-204" /></div>
            <div class="field"><label class="field-label" for="su-dept">Department</label>
              <select class="select" id="su-dept">
                <option>Computer Science</option>
                <option>Software Engineering</option>
                <option>Mathematics</option>
                <option>Physics</option>
              </select>
            </div>
            <div class="field"><label class="field-label" for="su-email">University Email</label><input class="input" id="su-email" type="email" autocomplete="username" placeholder="name@cfd.nu.edu.pk" /></div>
            <div class="field">
              <label class="field-label" for="su-pass">Password</label>
              <div class="input-wrap">
                <input class="input" id="su-pass" type="password" autocomplete="new-password" placeholder="8+ characters, with a letter and a number" style="padding-right:46px" />
                <button type="button" class="input-eye" data-toggle-pass="su-pass" aria-label="Show password"><span class="material-symbols-rounded">visibility</span></button>
              </div>
            </div>
            <div id="su-err"></div>
            <button type="submit" class="btn btn-primary btn-full" id="su-submit">Create Account</button>
            <button type="button" class="btn btn-text btn-full" id="auth-back-login-2">Already have an account? Log in</button>
          </form>
        </main>
      `;
    }

    // Default Login
    const campuses = [
      "FAST-NUCES (Chiniot-Faisalabad)",
      "FAST-NUCES (Lahore)",
      "FAST-NUCES (Islamabad)",
      "FAST-NUCES (Karachi)",
    ];
    const savedEmail = (() => { try { return localStorage.getItem("tf_email") || ""; } catch (e) { return ""; } })();
    const emailValue = state.loginEmailPrefill !== undefined ? state.loginEmailPrefill : savedEmail;
    return `
      <main class="login-screen">
        <section class="login-hero">
          <div class="hero-dots" aria-hidden="true"><i class="d-ok"></i><i class="d-busy"></i><i class="d-ok"></i><i class="d-off"></i><i class="d-ok"></i></div>
        </section>

        <section class="login-sheet">
          <div class="login-logo">
            <img src="/static/logo-mark.svg" alt="TFinder" width="56" height="56" />
            <div class="logo-word"><span>T</span>Finder</div>
          </div>

          <h1 class="login-title">Sign In</h1>

          <div class="workspace-label">Sign in workspace</div>
          <div class="segmented" role="tablist" aria-label="Sign in workspace">
            ${["student", "faculty", "ta"].map((r) => `
              <button type="button" class="seg-btn ${state.authRole === r ? "active" : ""}" data-auth-role="${r}">${r === "ta" ? "TA" : r[0].toUpperCase() + r.slice(1)}</button>
            `).join("")}
          </div>

          <form class="login-card" id="li-form" novalidate>
            <div class="field">
              <label class="field-label" for="li-uni">Campus</label>
              <div class="icon-field">
                <span class="icon-field-icon"><span class="material-symbols-rounded">school</span></span>
                <select class="select" id="li-uni">
                  ${campuses.map((c) => `<option ${state.authCampus === c ? "selected" : ""}>${esc(c)}</option>`).join("")}
                </select>
              </div>
            </div>

            <div class="field">
              <label class="field-label" for="li-email">University Email</label>
              <div class="icon-field">
                <span class="icon-field-icon"><span class="material-symbols-rounded">person</span></span>
                <input class="input" id="li-email" type="email" autocomplete="username" placeholder="name@cfd.nu.edu.pk" value="${esc(emailValue)}" />
              </div>
            </div>

            <div class="field">
              <label class="field-label" for="li-pass">Password</label>
              <div class="icon-field">
                <span class="icon-field-icon"><span class="material-symbols-rounded">lock</span></span>
                <input class="input" id="li-pass" type="password" autocomplete="current-password" placeholder="Password" style="padding-right:46px" />
                <button type="button" class="input-eye" data-toggle-pass="li-pass" aria-label="Show password"><span class="material-symbols-rounded">visibility</span></button>
              </div>
            </div>

            <div class="login-row">
              <label class="remember"><input type="checkbox" id="li-remember" ${savedEmail ? "checked" : ""} /> Remember me</label>
              <button type="button" class="link-btn" id="go-forgot">Forgot password?</button>
            </div>

            <div id="li-err"></div>
            <button type="submit" class="btn-pill btn-full" id="li-submit">Sign In</button>
          </form>

          <div class="login-links">
            <span class="caption" style="font-size:14px">New here?</span>
            <button type="button" class="link-btn" id="go-signup">Create an account</button>
          </div>
          <button type="button" class="btn btn-secondary btn-full" id="go-visitor">Contact faculty as a visitor</button>

          <p class="login-foot">Sign in to check faculty availability, manage office hours, or update TA tasks.</p>
        </section>
      </main>
    `;
  }

  // ---------------- STUDENT SCREENS ----------------
  function renderStudentHome() {
    let body = "";
    if (state.loading) {
      body = `<div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div>`;
    } else if (state.errorMsg) {
      body = `
        <div class="empty-state">
          <div class="empty-icon"><span class="material-symbols-rounded">wifi_off</span></div>
          <h2 class="h2">Couldn't load followed faculty</h2>
          <p class="caption">${esc(state.errorMsg)}</p>
          <button class="btn btn-primary" id="retry-stu-home">Try again</button>
        </div>
      `;
    } else if (!state.followed.length) {
      body = `
        <div class="empty-state">
          <div class="empty-icon"><span class="material-symbols-rounded">person_search</span></div>
          <h2 class="h2">No followed faculty yet</h2>
          <p class="caption">Search for a teacher and tap Follow to pin their live status here.</p>
          <button class="btn btn-primary" id="empty-go-search"><span class="material-symbols-rounded">search</span>Search Faculty</button>
        </div>
      `;
    } else {
      body = state.followed.map((f) => `
        <div class="card card-clickable" data-open-faculty="${f.id}">
          <div class="card-row">
            ${avatarHtml(f.initials, f.avatar_data)}
            <div class="card-body">
              <h3 class="card-title">${esc(f.name)}</h3>
              <p class="card-sub">${esc(f.department)}${f.show_room && f.room ? ` • ${esc(f.room)}` : ""}</p>
            </div>
            <span class="material-symbols-rounded" style="color:var(--muted)">chevron_right</span>
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
            ${statusBadge(f.status)}
            <span class="caption">${f.expected_free_time ? esc(f.expected_free_time) + " • " : ""}Updated ${esc(f.updated_at)}</span>
          </div>
        </div>
      `).join("");
    }

    return `
      ${renderHeader("Home", { rightRoleSwitch: true })}
      <main class="main-content with-nav">
        <div class="section-header">
          <div>
            <h1 class="h1">Followed Faculty</h1>
            <p class="caption">Live status before you walk to their office</p>
          </div>
        </div>
        <button class="input" id="home-search-jump" style="display:flex;align-items:center;gap:10px;color:var(--muted);text-align:left;cursor:pointer">
          <span class="material-symbols-rounded">search</span>
          <span>Search faculty by name or department…</span>
        </button>
        ${body}
      </main>
      ${renderBottomNav()}
    `;
  }

  function renderStudentSearch() {
    const depts = ["All", "Computer Science", "Mathematics", "Software Engineering", "Physics"];
    let resultsHtml = "";
    if (state.loading) {
      resultsHtml = `<div class="skeleton"></div><div class="skeleton"></div>`;
    } else if (!state.searchResults.length) {
      resultsHtml = `
        <div class="empty-state">
          <div class="empty-icon"><span class="material-symbols-rounded">search_off</span></div>
          <h2 class="h2">No faculty found</h2>
          <p class="caption">Check the spelling or try searching by another department.</p>
          <button class="btn btn-secondary" id="clear-search-btn">Clear search</button>
        </div>
      `;
    } else {
      resultsHtml = state.searchResults.map((f) => `
        <div class="card card-clickable" data-open-faculty="${f.id}">
          <div class="card-row">
            ${avatarHtml(f.initials, f.avatar_data)}
            <div class="card-body">
              <h3 class="card-title">${esc(f.name)}</h3>
              <p class="card-sub">${esc(f.department)}</p>
            </div>
            ${statusBadge(f.status)}
          </div>
        </div>
      `).join("");
    }

    return `
      ${renderHeader("Search")}
      <main class="main-content with-nav">
        <h1 class="h1">Find Faculty</h1>
        <div class="input-wrap">
          <input class="input" id="search-input" placeholder="Search name or department…" value="${esc(state.searchQuery)}" style="padding-right:44px" />
          ${state.searchQuery ? `<button class="input-eye" id="search-clear-x" aria-label="Clear search"><span class="material-symbols-rounded">close</span></button>` : ""}
        </div>
        <div class="chip-scroll">
          ${depts.map((d) => `<button class="chip ${state.searchDept === d ? "active" : ""}" data-dept="${esc(d)}">${esc(d)}</button>`).join("")}
        </div>
        ${resultsHtml}
      </main>
      ${renderBottomNav()}
    `;
  }

  function renderFacultyProfile() {
    const f = state.selectedFaculty;
    if (!f) return `${renderHeader("Faculty Profile", { showBack: true })}<main class="main-content"><div class="skeleton"></div></main>`;
    const isAvail = f.status === "Available";
    return `
      ${renderHeader("Faculty Profile", { showBack: true })}
      <main class="main-content with-nav">
        <div class="card">
          <div class="card-row">
            ${avatarHtml(f.initials, f.avatar_data, true)}
            <div class="card-body">
              <h1 class="h2">${esc(f.name)}</h1>
              <p class="card-sub">${esc(f.department)}</p>
              <div style="margin-top:6px">${statusBadge(f.status)}</div>
            </div>
          </div>
          <p class="caption">Updated ${esc(f.updated_at)}${f.expected_free_time ? ` • ${esc(f.expected_free_time)}` : ""}</p>
          ${f.status_note ? `<p style="margin:0;font-size:15px">${esc(f.status_note)}</p>` : ""}
          <div class="divider"></div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
            <div><span class="caption">Office</span><div style="font-weight:600;font-size:14px">${esc(f.room || "Not set yet")}</div></div>
            <div><span class="caption">Office hours</span><div style="font-weight:600;font-size:14px">${esc(f.office_hours)}</div></div>
          </div>
        </div>

        <button class="btn btn-primary btn-full" id="fp-req-btn">
          <span class="material-symbols-rounded">calendar_add_on</span>Request a meeting
        </button>

        <div class="btn-row">
          <button class="btn ${f.is_following ? "btn-primary" : "btn-secondary"}" id="fp-follow-btn">
            <span class="material-symbols-rounded">${f.is_following ? "check" : "bookmark_add"}</span>
            ${f.is_following ? "Following" : "Follow"}
          </button>
          <button class="btn btn-secondary" id="fp-msg-btn">
            <span class="material-symbols-rounded">chat</span>Message
          </button>
        </div>

        <div class="btn-row">
          ${!isAvail ? `
            <button class="btn ${f.notify_on ? "btn-primary" : "btn-secondary"}" id="fp-notify-btn">
              <span class="material-symbols-rounded">${f.notify_on ? "notifications_active" : "notifications"}</span>
              ${f.notify_on ? "Alert Set" : "Notify me when free"}
            </button>
          ` : ""}
          <button class="btn btn-secondary" id="fp-outside-btn">
            <span class="material-symbols-rounded">door_front</span>I'm at your office
          </button>
        </div>

        <div class="card">
          <h2 class="h2">Weekly Free & Scheduled Slots</h2>
          ${(f.slots || []).length ? f.slots.map((s) => `
            <div style="display:flex;align-items:center;justify-content:space-between;padding:8px 0;border-bottom:1px solid #F1F5F9">
              <div>
                <div style="font-weight:600;font-size:15px">${esc(s.slot_label)}</div>
                <div class="caption">${esc(s.block_type)} • ${esc(s.room)}</div>
              </div>
              ${s.open_for_meetings && !s.is_booked
                ? `<span class="status-pill status-available">Open</span>`
                : `<span class="status-pill status-neutral">${s.is_booked ? "Booked" : "Busy"}</span>`}
            </div>
          `).join("") : `<p class="caption">No timetable slots published.</p>`}
        </div>
      </main>
      ${renderBottomNav()}
    `;
  }

  function renderRequestForm() {
    const f = state.selectedFaculty;
    if (!f) return "";
    const openSlots = (f.slots || []).filter((s) => s.open_for_meetings);
    const availableSlots = openSlots.filter((s) => !s.is_booked);
    if (!state.requestSlot && availableSlots.length) {
      state.requestSlot = availableSlots[0].slot_label;
    }
    const reasons = ["Assignment help", "Grade query", "Project advice", "Other"];

    return `
      ${renderHeader("Request a meeting", { showBack: true })}
      <main class="main-content">
        <div class="card">
          <div class="card-row">
            ${avatarHtml(f.initials, f.avatar_data)}
            <div class="card-body">
              <h2 class="card-title">${esc(f.name)}</h2>
              ${statusBadge(f.status)}
            </div>
          </div>
        </div>

        ${!availableSlots.length ? `
          <div class="empty-state">
            <div class="empty-icon"><span class="material-symbols-rounded">event_busy</span></div>
            <h2 class="h2">No free slots available</h2>
            <p class="caption">All open office-hour slots are currently booked. You can set an availability alert or send a quick message.</p>
            <button class="btn btn-secondary btn-full" id="rf-back-btn">Back to Profile</button>
          </div>
        ` : `
          <div class="field">
            <label class="field-label">Choose a free slot (booked slots are locked)</label>
            <div class="chip-row">
              ${openSlots.map((s) => `
                <button class="chip ${state.requestSlot === s.slot_label ? "active" : ""}" data-req-slot="${esc(s.slot_label)}" ${s.is_booked ? "disabled" : ""}>
                  ${state.requestSlot === s.slot_label ? `<span class="material-symbols-rounded" style="font-size:18px">check</span>` : ""}
                  ${esc(s.slot_label)}${s.is_booked ? " (Booked)" : ""}
                </button>
              `).join("")}
            </div>
          </div>

          <div class="field">
            <label class="field-label">Reason</label>
            <div class="chip-row">
              ${reasons.map((r) => `
                <button class="chip ${state.requestReason === r ? "active" : ""}" data-req-reason="${esc(r)}">
                  ${state.requestReason === r ? `<span class="material-symbols-rounded" style="font-size:18px">check</span>` : ""}
                  ${esc(r)}
                </button>
              `).join("")}
            </div>
          </div>

          <div class="field">
            <label class="field-label">Description (optional)</label>
            <textarea class="textarea" id="rf-desc" maxlength="250" placeholder="Add a short note for ${esc(f.name)}">${esc(state.requestDesc)}</textarea>
          </div>

          <div id="rf-err"></div>
          <button class="btn btn-primary btn-full" id="rf-submit">Send request</button>
          <button class="btn btn-secondary btn-full" id="rf-cancel">Cancel</button>
        `}
      </main>
    `;
  }

  function renderStudentMeetings() {
    const segs = ["Requested", "Scheduled", "Past"];
    const filtered = state.meetings.filter((m) => {
      if (state.meetingSegment === "Requested") return m.status === "Pending" || m.status === "Suggested Time";
      if (state.meetingSegment === "Scheduled") return m.status === "Accepted";
      return m.status === "Declined";
    });

    let body = "";
    if (state.loading) {
      body = `<div class="skeleton"></div><div class="skeleton"></div>`;
    } else if (!filtered.length) {
      body = `
        <div class="empty-state">
          <div class="empty-icon"><span class="material-symbols-rounded">event_note</span></div>
          <h2 class="h2">No ${esc(state.meetingSegment.toLowerCase())} meetings</h2>
          <p class="caption">Search for a faculty member to book an available office-hour slot.</p>
          <button class="btn btn-primary" id="mtg-find-fac">Find Faculty</button>
        </div>
      `;
    } else {
      body = filtered.map((m) => `
        <div class="card">
          <div class="card-row">
            ${avatarHtml(m.faculty_initials, null)}
            <div class="card-body">
              <h3 class="card-title">${esc(m.faculty_name)}</h3>
              <p class="card-sub">${esc(m.slot_label)} • ${esc(m.reason)}</p>
            </div>
            ${statusBadge(m.status)}
          </div>
          ${m.description ? `<p class="caption" style="font-size:14px;color:var(--text);margin:0">${esc(m.description)}</p>` : ""}
          ${m.room && m.status === "Accepted" ? `<p class="caption">Location: ${esc(m.room)}</p>` : ""}
          ${m.status === "Suggested Time" ? `
            <div class="alert-banner alert-info">
              <span class="material-symbols-rounded">schedule_send</span>
              <span>Suggested alternate slot: <strong>${esc(m.suggested_slot)}</strong></span>
            </div>
            <div class="btn-row">
              <button class="btn btn-primary btn-sm" data-sugg-accept="${m.id}">Accept Suggested Time</button>
              <button class="btn btn-danger-outline btn-sm" data-sugg-decline="${m.id}">Decline</button>
            </div>
          ` : ""}
          ${m.status === "Pending" || m.status === "Accepted" ? `
            <div class="btn-row">
              ${m.status === "Pending" ? `<button class="btn btn-secondary btn-sm" data-edit-mtg="${m.id}">Edit Note</button>` : ""}
              <button class="btn btn-danger-outline btn-sm" data-cancel-mtg="${m.id}" data-cancel-name="${esc(m.faculty_name)}">Cancel Request</button>
            </div>
          ` : ""}
        </div>
      `).join("");
    }

    return `
      ${renderHeader("Meetings")}
      <main class="main-content with-nav">
        <h1 class="h1">Meetings</h1>
        <div class="segmented">
          ${segs.map((s) => `<button class="seg-btn ${state.meetingSegment === s ? "active" : ""}" data-mtg-seg="${s}">${s}</button>`).join("")}
        </div>
        ${body}
      </main>
      ${renderBottomNav()}
    `;
  }

  // ---------------- FACULTY SCREENS ----------------
  function renderFacultyRequestCards(filtered, emptyLabel) {
    if (!filtered.length) {
      return `
        <div class="empty-state">
          <div class="empty-icon"><span class="material-symbols-rounded">inbox</span></div>
          <h2 class="h2">No ${esc(emptyLabel)} requests</h2>
          <p class="caption">New student and visitor inquiries appear here in real time.</p>
        </div>
      `;
    }
    return filtered.map((r) => `
      <div class="card">
        <div class="section-header">
          <div>
            <h3 class="card-title">${esc(r.student_name || r.visitor_name || "Guest")}</h3>
            <p class="card-sub">${esc(r.roll_or_id || r.visitor_contact || "")} • ${esc(r.slot_label)}</p>
          </div>
          ${!r.student_id ? `<span class="role-pill">Visitor</span>` : statusBadge(r.status)}
        </div>
        <p style="margin:0;font-size:15px"><strong>${esc(r.reason)}:</strong> ${esc(r.description || "No additional note")}</p>
        ${r.suggested_slot ? `<p class="caption">Suggested: ${esc(r.suggested_slot)}</p>` : ""}
        ${r.status === "Pending" ? `
          <div class="btn-row">
            <button class="btn btn-primary btn-sm" data-fac-act="accept" data-req-id="${r.id}">Accept</button>
            <button class="btn btn-secondary btn-sm" data-fac-suggest="${r.id}">Suggest Time</button>
            <button class="btn btn-danger-outline btn-sm" data-fac-act="decline" data-req-id="${r.id}">Decline</button>
          </div>
        ` : ""}
      </div>
    `).join("");
  }

  function renderFacultyHome() {
    const p = state.facHome?.profile || {};
    const reqs = state.facHome?.requests || [];
    const tabs = ["Pending", "Accepted", "Visitor"];
    const filtered = reqs.filter((r) => {
      if (state.facReqTab === "Visitor") return !r.student_id && r.status === "Pending";
      if (state.facReqTab === "Pending") return !!r.student_id && (r.status === "Pending" || r.status === "Suggested Time");
      return r.status === "Accepted";
    });
    const pendingCount = reqs.filter((r) => r.status === "Pending").length;

    return `
      ${renderHeader("Faculty Home")}
      <main class="main-content with-nav">
        <div>
          <h1 class="h1">${esc(state.user.name)}</h1>
          <p class="caption">${esc(state.user.department)}${p.room ? ` • ${esc(p.room)}` : ""}</p>
        </div>

        <div class="card">
          <div class="section-header">
            <span class="caption" style="font-weight:600">My Current Status</span>
            <span class="caption">Updated ${esc(p.updated_at || "just now")}</span>
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
            ${statusBadge(p.status || "Available")}
            ${p.expected_free_time ? `<span class="caption">${esc(p.expected_free_time)}</span>` : ""}
          </div>
          ${p.status_note ? `<p style="margin:0;font-size:15px">${esc(p.status_note)}</p>` : ""}
          <button class="btn btn-primary btn-full" id="fac-go-status">
            <span class="material-symbols-rounded">edit_notifications</span>Update My Status
          </button>
        </div>

        <div class="section-header" id="fac-requests-sec">
          <h2 class="h2">Meeting & Visitor Requests</h2>
          <button class="btn btn-text" id="fac-open-reqs">${pendingCount} Pending →</button>
        </div>

        <div class="segmented">
          ${tabs.map((t) => `<button class="seg-btn ${state.facReqTab === t ? "active" : ""}" data-fac-tab="${t}">${t}</button>`).join("")}
        </div>

        ${renderFacultyRequestCards(filtered, state.facReqTab.toLowerCase())}
      </main>
      ${renderBottomNav()}
    `;
  }

  function renderFacultyRequests() {
    const reqs = state.facHome?.requests || [];
    const tabs = ["Pending", "Accepted", "Visitor"];
    const counts = {
      Pending: reqs.filter((r) => !!r.student_id && (r.status === "Pending" || r.status === "Suggested Time")).length,
      Accepted: reqs.filter((r) => r.status === "Accepted").length,
      Visitor: reqs.filter((r) => !r.student_id && r.status === "Pending").length,
    };
    const filtered = reqs.filter((r) => {
      if (state.facReqTab === "Visitor") return !r.student_id && r.status === "Pending";
      if (state.facReqTab === "Pending") return !!r.student_id && (r.status === "Pending" || r.status === "Suggested Time");
      return r.status === "Accepted";
    });

    return `
      ${renderHeader("Requests")}
      <main class="main-content with-nav">
        <div class="section-header">
          <h1 class="h1">Requests</h1>
          <span class="status-pill status-busy">${reqs.filter((r) => r.status === "Pending").length} Pending</span>
        </div>

        <div class="segmented">
          ${tabs.map((t) => `<button class="seg-btn ${state.facReqTab === t ? "active" : ""}" data-fac-tab="${t}">${t} (${counts[t]})</button>`).join("")}
        </div>

        ${state.loading ? `<div class="skeleton"></div><div class="skeleton"></div>` : renderFacultyRequestCards(filtered, state.facReqTab.toLowerCase())}
      </main>
      ${renderBottomNav()}
    `;
  }

  function renderFacultyStatus() {
    const p = state.facHome?.profile || {};
    if (!state.statusDraft) {
      state.statusDraft = {
        status: p.status || "Available",
        expected_free_time: p.expected_free_time || "",
        room: p.room || "",
        status_note: p.status_note || "",
        office_hours: p.office_hours || "",
        show_room: p.show_room !== undefined ? !!p.show_room : true,
        dirty: false,
      };
    }
    const d = state.statusDraft;
    const opts = [
      { name: "Available", desc: "Open for student walk-ins and requests" },
      { name: "In Class", desc: "Teaching a scheduled lecture or lab" },
      { name: "In Meeting", desc: "Occupied in a committee or student session" },
      { name: "Busy", desc: "On campus but temporarily unavailable" },
      { name: "Away", desc: "Off campus or unavailable today" },
    ];

    return `
      ${renderHeader("Update My Status", { showBack: true })}
      <main class="main-content">
        <div>
          <span class="caption" style="font-weight:600">Student View Preview</span>
          <div class="card" style="margin-top:6px">
            <div class="section-header">
              <strong>${esc(state.user.name)}</strong>
              ${statusBadge(d.status)}
            </div>
            <p class="caption" style="margin:0">
              ${d.expected_free_time ? esc(d.expected_free_time) + " • " : ""}
              ${d.show_room ? esc(d.room || "Room not set") : "Room hidden"}
            </p>
          </div>
        </div>

        <div class="field">
          <label class="field-label">1. Pick Status</label>
          ${opts.map((o) => `
            <div class="radio-card ${d.status === o.name ? "active" : ""}" data-status-opt="${o.name}">
              <div class="radio-dot"></div>
              <div class="card-body">
                <div style="font-weight:600;font-size:16px">${esc(o.name)}</div>
                <div class="caption">${esc(o.desc)}</div>
              </div>
            </div>
          `).join("")}
        </div>

        <div class="card">
          <div class="field">
            <label class="field-label">Expected Free / Return Time (optional)</label>
            <input class="input" id="st-free" value="${esc(d.expected_free_time)}" placeholder="e.g., Free at 12:30 PM or Until 2:00 PM" />
          </div>
          <div class="field">
            <label class="field-label">Status Note (optional)</label>
            <input class="input" id="st-note" value="${esc(d.status_note)}" placeholder="e.g., Walk-ins welcome for CS3014 queries" />
          </div>
          <div class="field">
            <label class="field-label">Office Room</label>
            <input class="input" id="st-room" value="${esc(d.room)}" placeholder="e.g., CS Faculty Block, Room 204" />
          </div>
          <div class="field">
            <label class="field-label">Weekly Office Hours Label</label>
            <input class="input" id="st-oh" value="${esc(d.office_hours)}" placeholder="e.g., Mon–Wed, 1:00–3:00 PM" />
          </div>
          <div class="section-header">
            <div>
              <div style="font-weight:600;font-size:15px">Show room number to students</div>
              <div class="caption">Turn off to keep your office location private</div>
            </div>
            <button class="switch ${d.show_room ? "on" : ""}" id="st-show-room" aria-pressed="${d.show_room}"><span class="switch-knob"></span></button>
          </div>
        </div>

        <button class="btn btn-primary btn-full" id="st-save">Save & Publish Status</button>
      </main>
    `;
  }

  function renderFacultySchedule() {
    const days = ["All", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const slots = (state.facSchedule.slots || []).filter((s) => state.facDayFilter === "All" || s.day_label === state.facDayFilter);
    const rem = !!state.facSchedule.post_lecture_reminder;

    return `
      ${renderHeader("Schedule")}
      <main class="main-content with-nav">
        <div class="section-header">
          <h1 class="h1">Weekly Timetable</h1>
          <button class="btn btn-primary btn-sm" id="sch-add-btn"><span class="material-symbols-rounded">add</span>Add Slot</button>
        </div>

        <div class="card">
          <div class="section-header">
            <div>
              <div style="font-weight:600;font-size:15px">Post-lecture status reminders</div>
              <div class="caption">Prompts a 1-tap status update when a lecture ends</div>
            </div>
            <button class="switch ${rem ? "on" : ""}" id="sch-rem-toggle" aria-pressed="${rem}"><span class="switch-knob"></span></button>
          </div>
        </div>

        <div class="chip-scroll">
          ${days.map((d) => `<button class="chip ${state.facDayFilter === d ? "active" : ""}" data-sch-day="${d}">${d}</button>`).join("")}
        </div>

        ${!slots.length ? `
          <div class="empty-state">
            <div class="empty-icon"><span class="material-symbols-rounded">calendar_today</span></div>
            <h2 class="h2">No slots on ${esc(state.facDayFilter)}</h2>
            <p class="caption">Tap Add Slot to open office hours or block busy times.</p>
          </div>
        ` : slots.map((s) => `
          <div class="card">
            <div class="section-header">
              <div>
                <h3 class="card-title">${esc(s.slot_label)}</h3>
                <p class="card-sub">${esc(s.block_type)} • ${esc(s.room)}</p>
              </div>
              ${s.open_for_meetings ? `<span class="status-pill status-available">Bookable</span>` : `<span class="status-pill status-neutral">${esc(s.block_type)}</span>`}
            </div>
            <div class="btn-row">
              ${s.block_type !== "Lecture" ? `
                <button class="btn btn-secondary btn-sm" data-sch-toggle="${s.id}">
                  ${s.open_for_meetings ? "Mark Busy" : "Open for Meetings"}
                </button>
              ` : ""}
              <button class="btn btn-danger-outline btn-sm" data-sch-del="${s.id}">Delete Slot</button>
            </div>
          </div>
        `).join("")}
      </main>
      ${renderBottomNav()}
    `;
  }

  function renderFacultyMore() {
    const p = state.facHome?.profile || {};
    const tasks = state.facTasks || [];
    return `
      ${renderHeader("More & TA Tasks")}
      <main class="main-content with-nav">
        <h1 class="h1">Privacy & TA Tasks</h1>

        <div class="card">
          <h2 class="h2">Privacy Controls</h2>
          <div class="section-header">
            <div>
              <div style="font-weight:600;font-size:15px">Show Office Room</div>
              <div class="caption">Display room on student profiles</div>
            </div>
            <button class="switch ${p.show_room ? "on" : ""}" id="priv-room"><span class="switch-knob"></span></button>
          </div>
          <div class="divider"></div>
          <div class="section-header">
            <div>
              <div style="font-weight:600;font-size:15px">Allow Visitor Requests</div>
              <div class="caption">Accept inquiries from outside guests</div>
            </div>
            <button class="switch ${p.allow_visitors ? "on" : ""}" id="priv-visitors"><span class="switch-knob"></span></button>
          </div>
        </div>

        <div class="section-header">
          <h2 class="h2">Assigned TA Tasks</h2>
          <button class="btn btn-primary btn-sm" id="fac-new-task"><span class="material-symbols-rounded">add_task</span>Create Task</button>
        </div>

        ${!tasks.length ? `
          <div class="empty-state">
            <div class="empty-icon"><span class="material-symbols-rounded">assignment</span></div>
            <h2 class="h2">No TA tasks created yet</h2>
            <p class="caption">Assign grading, lab prep, or rubric tasks directly to your TAs.</p>
          </div>
        ` : tasks.map((t) => `
          <div class="card">
            <div class="section-header">
              <div>
                <h3 class="card-title">${esc(t.title)}</h3>
                <p class="card-sub">${esc(t.ta_name)} (${esc(t.ta_roll)}) • Due ${esc(t.due_label)}</p>
              </div>
              ${statusBadge(t.status)}
            </div>
            <p class="caption" style="margin:0;color:var(--text)">${esc(t.instructions)}</p>
            ${t.completion_note ? `<p class="caption"><strong>TA Note:</strong> ${esc(t.completion_note)}</p>` : ""}
            <div class="btn-row">
              <button class="btn btn-secondary btn-sm" data-fac-edit-task="${t.id}">Edit</button>
              <button class="btn btn-danger-outline btn-sm" data-fac-del-task="${t.id}">Delete</button>
            </div>
          </div>
        `).join("")}

        <div class="btn-row">
          <button class="btn btn-secondary" id="fac-open-profile"><span class="material-symbols-rounded">person</span>Account & Edit Profile</button>
          <button class="btn btn-danger-outline" id="fac-logout-btn"><span class="material-symbols-rounded">logout</span>Log out</button>
        </div>
      </main>
      ${renderBottomNav()}
    `;
  }

  // ---------------- TA SCREENS ----------------
  function renderTaHome() {
    const tasks = state.taHome?.tasks || [];
    const sup = state.taHome?.supervisor;
    const pendingCnt = tasks.filter((t) => t.status !== "Done").length;
    const doneCnt = tasks.filter((t) => t.status === "Done").length;
    const priority = tasks.filter((t) => t.status !== "Done").slice(0, 3);

    return `
      ${renderHeader("TA Home", { rightRoleSwitch: true })}
      <main class="main-content with-nav">
        <div>
          <h1 class="h1">TA Workspace</h1>
          <p class="caption">${esc(state.user.name)} • ${esc(state.user.roll_or_id)}</p>
        </div>

        ${sup ? `
          <div class="card card-clickable" data-open-faculty="${sup.id}">
            <div class="section-header">
              <span class="caption" style="font-weight:600">Supervising Faculty</span>
              <span class="caption">Updated ${esc(sup.updated_at)}</span>
            </div>
            <div class="card-row">
              <div class="card-body">
                <h2 class="card-title">${esc(sup.name)}</h2>
                <p class="card-sub">${sup.show_room ? esc(sup.room) : "Room hidden"}</p>
              </div>
              ${statusBadge(sup.status)}
            </div>
          </div>
        ` : ""}

        <div class="grid-2">
          <button class="metric-tile" id="ta-tile-pending">
            <div class="metric-num">${pendingCnt}</div>
            <div class="caption" style="font-weight:600">Pending Tasks</div>
          </button>
          <button class="metric-tile" id="ta-tile-done">
            <div class="metric-num" style="color:var(--avail-solid)">${doneCnt}</div>
            <div class="caption" style="font-weight:600">Completed</div>
          </button>
        </div>

        <div class="section-header">
          <h2 class="h2">Priority Tasks</h2>
          <button class="btn btn-text" id="ta-view-all">View all</button>
        </div>

        ${!priority.length ? `
          <div class="empty-state">
            <div class="empty-icon"><span class="material-symbols-rounded">task_alt</span></div>
            <h2 class="h2">All caught up!</h2>
            <p class="caption">No active TA tasks remaining.</p>
          </div>
        ` : priority.map((t) => `
          <div class="card card-clickable" data-open-task="${t.id}">
            <div class="section-header">
              <div>
                <h3 class="card-title">${esc(t.title)}</h3>
                <p class="card-sub">${esc(t.faculty_name)} • Due ${esc(t.due_label)}</p>
              </div>
              <span class="material-symbols-rounded" style="color:var(--muted)">chevron_right</span>
            </div>
            ${statusBadge(t.status)}
          </div>
        `).join("")}
      </main>
      ${renderBottomNav()}
    `;
  }

  function renderTaTasks() {
    const tasks = state.taHome?.tasks || [];
    const pendingCnt = tasks.filter((t) => t.status !== "Done").length;
    const doneCnt = tasks.filter((t) => t.status === "Done").length;
    const filtered = tasks.filter((t) => {
      if (state.taFilter === "Not completed") return t.status !== "Done";
      if (state.taFilter === "Done") return t.status === "Done";
      return true;
    });

    return `
      ${renderHeader("TA Tasks")}
      <main class="main-content with-nav">
        <div class="section-header">
          <h1 class="h1">TA Tasks</h1>
          <span class="caption">${tasks.length} total</span>
        </div>
        <div class="chip-scroll">
          <button class="chip ${state.taFilter === "All" ? "active" : ""}" data-ta-filter="All">All (${tasks.length})</button>
          <button class="chip ${state.taFilter === "Not completed" ? "active" : ""}" data-ta-filter="Not completed">Not completed (${pendingCnt})</button>
          <button class="chip ${state.taFilter === "Done" ? "active" : ""}" data-ta-filter="Done">Done (${doneCnt})</button>
        </div>
        ${!filtered.length ? `
          <div class="empty-state">
            <div class="empty-icon"><span class="material-symbols-rounded">assignment_turned_in</span></div>
            <h2 class="h2">No tasks in this category</h2>
            <p class="caption">Switch filter tabs or check back later.</p>
          </div>
        ` : filtered.map((t) => `
          <div class="card card-clickable" data-open-task="${t.id}">
            <div class="section-header">
              <div>
                <h3 class="card-title">${esc(t.title)}</h3>
                <p class="card-sub">${esc(t.faculty_name)} • Due ${esc(t.due_label)}</p>
              </div>
              <span class="material-symbols-rounded" style="color:var(--muted)">chevron_right</span>
            </div>
            ${statusBadge(t.status)}
          </div>
        `).join("")}
      </main>
      ${renderBottomNav()}
    `;
  }

  function renderTaTaskDetail() {
    const t = state.selectedTask;
    if (!t) return "";
    return `
      ${renderHeader("Task Detail", { showBack: true })}
      <main class="main-content">
        <div class="card">
          <div class="section-header">
            <span class="caption" style="font-weight:600">${esc(t.course)}</span>
            ${statusBadge(t.status)}
          </div>
          <h1 class="h1">${esc(t.title)}</h1>
          <div class="divider"></div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
            <div><span class="caption">Assigned by</span><div style="font-weight:600">${esc(t.faculty_name)}</div></div>
            <div><span class="caption">Due</span><div style="font-weight:600">${esc(t.due_label)}</div></div>
          </div>
        </div>

        <div class="card">
          <h2 class="h2">Instructions</h2>
          <p style="margin:0;font-size:15px">${esc(t.instructions)}</p>
        </div>

        <div class="field">
          <label class="field-label">Completion Note (Optional)</label>
          <textarea class="textarea" id="ta-note" maxlength="150" placeholder="e.g., 45/45 graded, 3 scripts left on desk">${esc(t.completion_note || "")}</textarea>
          <span class="caption">Shared with ${esc(t.faculty_name)} when updated</span>
        </div>

        <div class="btn-row">
          <button class="btn btn-secondary" id="ta-set-progress">Mark In Progress</button>
          <button class="btn btn-primary" id="ta-set-done">${t.status === "Done" ? "Reopen Task" : "Mark as Done"}</button>
        </div>
      </main>
    `;
  }

  // ---------------- SHARED SCREENS ----------------
  function renderMessages() {
    const q = state.msgQuery.trim().toLowerCase();
    const list = state.conversations.filter((c) => !q || c.name.toLowerCase().includes(q) || c.last_body.toLowerCase().includes(q));
    return `
      ${renderHeader("Messages")}
      <main class="main-content with-nav">
        <h1 class="h1">Messages</h1>
        <input class="input" id="msg-search" placeholder="Search faculty or messages…" value="${esc(state.msgQuery)}" />
        ${!list.length ? `
          <div class="empty-state">
            <div class="empty-icon"><span class="material-symbols-rounded">forum</span></div>
            <h2 class="h2">No conversations found</h2>
            <p class="caption">Open a faculty profile to start an academic conversation.</p>
          </div>
        ` : list.map((c) => `
          <div class="card card-clickable" data-open-chat="${c.peer_id}">
            <div class="card-row">
              ${avatarHtml(c.initials, c.avatar_data)}
              <div class="card-body">
                <div class="section-header">
                  <h3 class="card-title">${esc(c.name)}</h3>
                  <span class="caption">${esc(c.last_time)}</span>
                </div>
                <div style="display:flex;align-items:center;gap:6px;margin:4px 0">
                  <span class="role-pill" style="font-size:11px;padding:2px 8px">${esc(c.role)}</span>
                  ${c.faculty_status ? statusBadge(c.faculty_status) : ""}
                </div>
                <div class="section-header">
                  <p class="caption" style="margin:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(c.last_body)}</p>
                  ${c.unread ? `<span class="badge-dot" style="position:static">${c.unread}</span>` : ""}
                </div>
              </div>
            </div>
          </div>
        `).join("")}
      </main>
      ${renderBottomNav()}
    `;
  }

  function renderChat() {
    const peer = state.thread?.peer;
    const msgs = state.thread?.messages || [];
    if (!peer) return `${renderHeader("Chat", { showBack: true })}<main class="main-content"><div class="skeleton"></div></main>`;
    const quickChips = ["I'm outside your office", "Running 5 mins late", "Confirming my meeting slot"];
    return `
      <header class="app-header">
        <div class="header-left">
          <button class="icon-btn" id="hdr-back"><span class="material-symbols-rounded">arrow_back</span></button>
          <div style="min-width:0">
            <div style="font-weight:700;font-size:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(peer.name)}</div>
            <div class="caption">${peer.faculty_status ? esc(peer.faculty_status) : esc(peer.role)}</div>
          </div>
        </div>
        ${peer.faculty_status ? statusBadge(peer.faculty_status) : ""}
      </header>
      <div class="chat-messages" id="chat-scroll">
        ${!msgs.length ? `<p class="caption" style="text-align:center;margin:auto">Send a quick academic message below.</p>` : msgs.map((m) => `
          <div class="bubble ${m.sender_id === state.user.id ? "out" : "in"}">
            <div>${esc(m.body)}</div>
            <div class="bubble-time">${esc(m.created_at)}</div>
          </div>
        `).join("")}
      </div>
      <div class="chat-composer">
        <div class="chip-scroll">
          ${quickChips.map((q) => `<button class="chip" style="min-height:34px;font-size:13px" data-quick-msg="${esc(q)}">${esc(q)}</button>`).join("")}
        </div>
        <div style="display:flex;gap:8px;align-items:center">
          <input class="input" id="chat-input" maxlength="300" placeholder="Type an academic message…" />
          <button class="btn btn-primary" id="chat-send" style="min-width:48px;padding:0 12px" aria-label="Send message">
            <span class="material-symbols-rounded">send</span>
          </button>
        </div>
      </div>
    `;
  }

  function renderNotifications() {
    const list = state.notifications || [];
    return `
      ${renderHeader("Notifications", { showBack: true })}
      <main class="main-content">
        <div class="section-header">
          <h1 class="h1">Notifications</h1>
          ${list.length ? `<button class="btn btn-text" id="notif-read-all">Mark all read</button>` : ""}
        </div>
        ${!list.length ? `
          <div class="empty-state">
            <div class="empty-icon"><span class="material-symbols-rounded">notifications_off</span></div>
            <h2 class="h2">No notifications yet</h2>
            <p class="caption">Availability alerts, meeting updates, and TA task notifications appear here.</p>
          </div>
        ` : list.map((n) => `
          <div class="card" style="${n.is_read ? "" : "border-color:var(--primary);background:var(--primary-soft)"}">
            <div class="section-header">
              <strong>${esc(n.title)}</strong>
              <span class="caption">${esc(n.created_at)}</span>
            </div>
            <p style="margin:0;font-size:15px">${esc(n.body)}</p>
          </div>
        `).join("")}
      </main>
    `;
  }

  function renderProfile() {
    const u = state.user;
    return `
      ${renderHeader("Profile", { showBack: u.active_role === "faculty" })}
      <main class="main-content with-nav">
        <div class="card">
          <div class="card-row">
            ${avatarHtml(u.initials, u.avatar_data, true)}
            <div class="card-body">
              <h1 class="h2">${esc(u.name)}</h1>
              <p class="card-sub">${esc(u.roll_or_id)} • ${esc(u.active_role.toUpperCase())}</p>
            </div>
          </div>
          <div class="btn-row">
            <label class="btn btn-secondary btn-sm" style="cursor:pointer">
              <span class="material-symbols-rounded">photo_camera</span>Update Pic
              <input type="file" id="prof-pic-input" accept="image/*" style="display:none" />
            </label>
            <button class="btn btn-secondary btn-sm" id="prof-edit-btn">
              <span class="material-symbols-rounded">edit</span>Edit Profile
            </button>
          </div>
        </div>

        <div class="card">
          <h2 class="h2">University Account</h2>
          <div><span class="caption">University</span><div style="font-weight:600">${esc(u.university)}</div></div>
          <div><span class="caption">Department</span><div style="font-weight:600">${esc(u.department)}</div></div>
          <div><span class="caption">Email</span><div style="font-weight:600">${esc(u.email)}</div></div>
        </div>

        <div class="card">
          <div class="section-header">
            <div>
              <div style="font-weight:600;font-size:15px">Availability & meeting alerts</div>
              <div class="caption">Notify me when followed faculty turn Available</div>
            </div>
            <button class="switch ${u.notify_enabled ? "on" : ""}" id="prof-notify-sw"><span class="switch-knob"></span></button>
          </div>
          ${u.can_switch_ta || u.role === "ta" ? `
            <div class="divider"></div>
            <button class="btn btn-secondary btn-full" id="prof-switch-ta">
              <span class="material-symbols-rounded">swap_horiz</span>
              Switch to ${u.active_role === "ta" ? "Student" : "TA"} Workspace
            </button>
          ` : ""}
          <div class="divider"></div>
          <button class="btn btn-secondary btn-full" id="prof-faq-btn">
            <span class="material-symbols-rounded">help</span>Help & Privacy FAQ
          </button>
          <button class="btn btn-danger-outline btn-full" id="prof-logout-btn">
            <span class="material-symbols-rounded">logout</span>Log out
          </button>
        </div>
      </main>
      ${u.active_role !== "faculty" ? renderBottomNav() : ""}
    `;
  }

  // ---------------- MAIN RENDER + EVENTS ----------------
  function render() {
    if (!state.user) {
      appEl.innerHTML = renderAuth();
      bindAuthEvents();
      return;
    }

    let html = "";
    switch (state.screen) {
      case "stu_home": html = renderStudentHome(); break;
      case "stu_search": html = renderStudentSearch(); break;
      case "fac_profile": html = renderFacultyProfile(); break;
      case "req_form": html = renderRequestForm(); break;
      case "stu_meetings": html = renderStudentMeetings(); break;
      case "fac_home": html = renderFacultyHome(); break;
      case "fac_requests": html = renderFacultyRequests(); break;
      case "fac_status": html = renderFacultyStatus(); break;
      case "fac_schedule": html = renderFacultySchedule(); break;
      case "fac_more": html = renderFacultyMore(); break;
      case "ta_home": html = renderTaHome(); break;
      case "ta_tasks": html = renderTaTasks(); break;
      case "ta_task_detail": html = renderTaTaskDetail(); break;
      case "messages": html = renderMessages(); break;
      case "chat": html = renderChat(); break;
      case "notifications": html = renderNotifications(); break;
      case "profile": html = renderProfile(); break;
      default: html = renderStudentHome();
    }
    appEl.innerHTML = html;
    bindAppEvents();
  }

  function bindAuthEvents() {
    document.querySelectorAll("[data-auth-role]").forEach((btn) => {
      btn.onclick = () => {
        const emailEl = document.getElementById("li-email");
        const uniEl = document.getElementById("li-uni") || document.getElementById("su-uni");
        if (emailEl) state.loginEmailPrefill = emailEl.value;
        if (uniEl) state.authCampus = uniEl.value;
        state.authRole = btn.dataset.authRole;
        render();
      };
    });

    document.querySelectorAll("[data-toggle-pass]").forEach((btn) => {
      btn.onclick = () => {
        const inp = document.getElementById(btn.dataset.togglePass);
        if (!inp) return;
        const show = inp.type === "password";
        inp.type = show ? "text" : "password";
        btn.setAttribute("aria-label", show ? "Hide password" : "Show password");
        const icon = btn.querySelector(".material-symbols-rounded");
        if (icon) icon.textContent = show ? "visibility_off" : "visibility";
      };
    });

    const liForm = document.getElementById("li-form");
    const liSubmit = document.getElementById("li-submit");
    if (liForm && liSubmit) {
      liForm.onsubmit = async (ev) => {
        ev.preventDefault();
        const email = document.getElementById("li-email").value.trim();
        const password = document.getElementById("li-pass").value;
        const uniEl = document.getElementById("li-uni");
        if (uniEl) state.authCampus = uniEl.value;
        const errBox = document.getElementById("li-err");
        errBox.innerHTML = "";
        liSubmit.disabled = true;
        liSubmit.textContent = "Signing in…";
        try {
          await api("/api/auth/login", { method: "POST", body: JSON.stringify({ email, password, role: state.authRole }) });
          try { const rm = document.getElementById("li-remember"); if (rm && rm.checked) localStorage.setItem("tf_email", email); else localStorage.removeItem("tf_email"); } catch (e) {}
          await refreshMe();
          state.history = [];
          navigate(defaultHomeForRole(), false);
        } catch (e) {
          errBox.innerHTML = `<div class="field-error"><span class="material-symbols-rounded">error</span><span>${esc(e.message)}</span></div>`;
          liSubmit.disabled = false;
          liSubmit.textContent = "Sign In";
        }
      };
    }

    const goSignup = document.getElementById("go-signup");
    if (goSignup) goSignup.onclick = () => { state.authMode = "signup"; render(); };

    const goForgot = document.getElementById("go-forgot");
    if (goForgot) goForgot.onclick = () => { state.authMode = "forgot"; state.fpCodeSent = false; render(); };

    const goVisitor = document.getElementById("go-visitor");
    if (goVisitor) {
      goVisitor.onclick = async () => {
        state.authMode = "visitor";
        render();
        try {
          const data = await api("/api/public/faculty-list");
          const sel = document.getElementById("v-fac");
          if (sel) {
            sel.innerHTML = (data.faculty || []).map((f) => `<option value="${f.id}">${esc(f.name)} (${esc(f.department)})</option>`).join("") || `<option value="">No faculty accepting visitors</option>`;
          }
        } catch (e) { toast(e.message, "error"); }
      };
    }

    const backLogin = document.getElementById("auth-back-login") || document.getElementById("auth-back-login-2") || document.getElementById("v-cancel") || document.getElementById("v-done-login");
    if (backLogin) backLogin.onclick = () => { state.authMode = "login"; render(); };
    const back2 = document.getElementById("auth-back-login-2");
    if (back2) back2.onclick = () => { state.authMode = "login"; render(); };

    const suForm = document.getElementById("su-form");
    const suSubmit = document.getElementById("su-submit");
    if (suForm && suSubmit) {
      suForm.onsubmit = async (ev) => {
        ev.preventDefault();
        const errBox = document.getElementById("su-err");
        errBox.innerHTML = "";
        suSubmit.disabled = true;
        suSubmit.textContent = "Creating account…";
        try {
          const university = document.getElementById("su-uni")?.value || state.authCampus;
          state.authCampus = university;
          await api("/api/auth/signup", {
            method: "POST",
            body: JSON.stringify({
              name: document.getElementById("su-name").value,
              roll_or_id: document.getElementById("su-id").value,
              department: document.getElementById("su-dept").value,
              university,
              email: document.getElementById("su-email").value,
              password: document.getElementById("su-pass").value,
              role: state.authRole,
            }),
          });
          await refreshMe();
          state.authMode = "login";
          state.history = [];
          navigate(defaultHomeForRole(), false);
        } catch (e) {
          errBox.innerHTML = `<div class="field-error"><span class="material-symbols-rounded">error</span><span>${esc(e.message)}</span></div>`;
          suSubmit.disabled = false;
          suSubmit.textContent = "Create Account";
        }
      };
    }

    const fpForm = document.getElementById("fp-form");
    if (fpForm) {
      fpForm.onsubmit = async (ev) => {
        ev.preventDefault();
        if (!state.fpCodeSent) {
          const email = document.getElementById("fp-email").value.trim();
          try {
            await api("/api/auth/forgot-password", { method: "POST", body: JSON.stringify({ email }) });
            state.fpEmail = email;
            state.fpCodeSent = true;
            render();
          } catch (e) {
            document.getElementById("fp-err").innerHTML = `<div class="field-error"><span class="material-symbols-rounded">error</span><span>${esc(e.message)}</span></div>`;
          }
        } else {
          try {
            await api("/api/auth/reset-password", {
              method: "POST",
              body: JSON.stringify({
                email: state.fpEmail,
                code: document.getElementById("fp-code").value,
                new_password: document.getElementById("fp-pass").value,
              }),
            });
            toast("Password updated. Please log in.");
            state.authMode = "login";
            render();
          } catch (e) {
            document.getElementById("fp-err").innerHTML = `<div class="field-error"><span class="material-symbols-rounded">error</span><span>${esc(e.message)}</span></div>`;
          }
        }
      };
    }

    const vSubmit = document.getElementById("v-submit");
    if (vSubmit) {
      vSubmit.onclick = async () => {
        try {
          const res = await api("/api/visitor-request", {
            method: "POST",
            body: JSON.stringify({
              name: document.getElementById("v-name").value,
              contact: document.getElementById("v-contact").value,
              faculty_id: Number(document.getElementById("v-fac").value),
              reason: document.getElementById("v-reason").value,
            }),
          });
          state.visitorFacultyName = res.faculty_name;
          state.authMode = "visitor_sent";
          render();
        } catch (e) {
          document.getElementById("v-err").innerHTML = `<div class="field-error"><span class="material-symbols-rounded">error</span><span>${esc(e.message)}</span></div>`;
        }
      };
    }
  }

  function bindAppEvents() {
    const back = document.getElementById("hdr-back");
    if (back) back.onclick = goBack;

    const bell = document.getElementById("hdr-bell");
    if (bell) bell.onclick = () => navigate("notifications");

    const hdrSwitch = document.getElementById("hdr-switch-role");
    if (hdrSwitch) {
      hdrSwitch.onclick = () => switchWorkspace(state.user.active_role === "ta" ? "student" : "ta");
    }

    document.querySelectorAll("[data-nav]").forEach((btn) => {
      btn.onclick = () => {
        const target = btn.dataset.nav;
        state.history = [];
        navigate(target, false);
      };
    });

    // Open faculty profile
    document.querySelectorAll("[data-open-faculty]").forEach((el) => {
      el.onclick = async () => {
        try {
          const data = await api(`/api/faculty/${el.dataset.openFaculty}`);
          state.selectedFaculty = data.faculty;
          state.requestSlot = "";
          state.requestDesc = "";
          navigate("fac_profile");
        } catch (e) { toast(e.message, "error"); }
      };
    });

    const homeJump = document.getElementById("home-search-jump");
    if (homeJump) homeJump.onclick = () => navigate("stu_search");
    const emptySearch = document.getElementById("empty-go-search");
    if (emptySearch) emptySearch.onclick = () => navigate("stu_search");
    const retryStu = document.getElementById("retry-stu-home");
    if (retryStu) retryStu.onclick = () => loadScreenData("stu_home");

    // Search
    const searchInp = document.getElementById("search-input");
    if (searchInp) {
      searchInp.oninput = (e) => {
        state.searchQuery = e.target.value;
        clearTimeout(state._searchT);
        state._searchT = setTimeout(() => loadScreenData("stu_search"), 180);
      };
    }
    const clearX = document.getElementById("search-clear-x") || document.getElementById("clear-search-btn");
    if (clearX) {
      clearX.onclick = () => {
        state.searchQuery = "";
        state.searchDept = "All";
        loadScreenData("stu_search");
      };
    }
    document.querySelectorAll("[data-dept]").forEach((btn) => {
      btn.onclick = () => {
        state.searchDept = btn.dataset.dept;
        loadScreenData("stu_search");
      };
    });

    // Faculty Profile actions
    const fpReq = document.getElementById("fp-req-btn");
    if (fpReq) fpReq.onclick = () => navigate("req_form");
    const fpFollow = document.getElementById("fp-follow-btn");
    if (fpFollow) {
      fpFollow.onclick = async () => {
        const res = await api(`/api/faculty/${state.selectedFaculty.id}/follow`, { method: "POST" });
        state.selectedFaculty.is_following = res.is_following;
        toast(res.is_following ? `Pinned ${state.selectedFaculty.name} to Home` : "Removed from Home");
        render();
      };
    }
    const fpNotify = document.getElementById("fp-notify-btn");
    if (fpNotify) {
      fpNotify.onclick = async () => {
        const res = await api(`/api/faculty/${state.selectedFaculty.id}/notify`, { method: "POST" });
        state.selectedFaculty.notify_on = res.notify_on;
        toast(res.notify_on ? `You will be notified when ${state.selectedFaculty.name} becomes Available.` : "Availability alert removed");
        render();
      };
    }
    const fpMsg = document.getElementById("fp-msg-btn");
    if (fpMsg) {
      fpMsg.onclick = () => {
        state.activePeerId = state.selectedFaculty.id;
        navigate("chat");
      };
    }
    const fpOut = document.getElementById("fp-outside-btn");
    if (fpOut) {
      fpOut.onclick = () => {
        openModal(`
          <h2 class="h2">Notify ${esc(state.selectedFaculty.name)}?</h2>
          <p class="caption" style="font-size:15px">This sends a one-tap alert letting them know you are outside their office.</p>
          <div class="btn-row">
            <button class="btn btn-secondary" id="out-no">Cancel</button>
            <button class="btn btn-primary" id="out-yes">Send Alert</button>
          </div>
        `);
        document.getElementById("out-no").onclick = closeModal;
        document.getElementById("out-yes").onclick = async () => {
          closeModal();
          const res = await api(`/api/faculty/${state.selectedFaculty.id}/at-office`, { method: "POST" });
          toast(res.message);
        };
      };
    }

    // Request Form
    document.querySelectorAll("[data-req-slot]").forEach((b) => {
      b.onclick = () => { state.requestSlot = b.dataset.reqSlot; render(); };
    });
    document.querySelectorAll("[data-req-reason]").forEach((b) => {
      b.onclick = () => { state.requestReason = b.dataset.reqReason; render(); };
    });
    const rfDesc = document.getElementById("rf-desc");
    if (rfDesc) rfDesc.oninput = (e) => { state.requestDesc = e.target.value; };
    const rfCancel = document.getElementById("rf-cancel") || document.getElementById("rf-back-btn");
    if (rfCancel) rfCancel.onclick = goBack;
    const rfSubmit = document.getElementById("rf-submit");
    if (rfSubmit) {
      rfSubmit.onclick = async () => {
        try {
          await api("/api/meetings", {
            method: "POST",
            body: JSON.stringify({
              faculty_id: state.selectedFaculty.id,
              slot_label: state.requestSlot,
              reason: state.requestReason,
              description: state.requestDesc,
            }),
          });
          toast("Request sent. Status: Pending in Meetings.");
          state.meetingSegment = "Requested";
          state.history = [];
          navigate("stu_meetings", false);
        } catch (e) {
          document.getElementById("rf-err").innerHTML = `<div class="field-error"><span class="material-symbols-rounded">error</span><span>${esc(e.message)}</span></div>`;
        }
      };
    }

    // Meetings
    document.querySelectorAll("[data-mtg-seg]").forEach((b) => {
      b.onclick = () => { state.meetingSegment = b.dataset.mtgSeg; render(); };
    });
    const mtgFind = document.getElementById("mtg-find-fac");
    if (mtgFind) mtgFind.onclick = () => navigate("stu_search");
    document.querySelectorAll("[data-sugg-accept]").forEach((b) => {
      b.onclick = async () => {
        await api(`/api/meetings/${b.dataset.suggAccept}/respond-suggestion`, { method: "POST", body: JSON.stringify({ decision: "accept" }) });
        toast("Suggested time accepted!");
        loadScreenData("stu_meetings");
      };
    });
    document.querySelectorAll("[data-sugg-decline]").forEach((b) => {
      b.onclick = async () => {
        await api(`/api/meetings/${b.dataset.suggDecline}/respond-suggestion`, { method: "POST", body: JSON.stringify({ decision: "decline" }) });
        toast("Suggested time declined.");
        loadScreenData("stu_meetings");
      };
    });
    document.querySelectorAll("[data-cancel-mtg]").forEach((b) => {
      b.onclick = () => {
        openModal(`
          <h2 class="h2">Cancel meeting request?</h2>
          <p class="caption" style="font-size:15px">${esc(b.dataset.cancelName)} will no longer see your request.</p>
          <div class="btn-row">
            <button class="btn btn-secondary" id="cm-keep">Keep Request</button>
            <button class="btn btn-danger" id="cm-yes">Yes, Cancel</button>
          </div>
        `);
        document.getElementById("cm-keep").onclick = closeModal;
        document.getElementById("cm-yes").onclick = async () => {
          closeModal();
          await api(`/api/meetings/${b.dataset.cancelMtg}/cancel`, { method: "POST" });
          toast("Meeting request cancelled.");
          loadScreenData("stu_meetings");
        };
      };
    });
    document.querySelectorAll("[data-edit-mtg]").forEach((b) => {
      b.onclick = () => {
        const m = state.meetings.find((x) => x.id === Number(b.dataset.editMtg));
        if (!m) return;
        openModal(`
          <h2 class="h2">Edit Meeting Request</h2>
          <div class="field"><label class="field-label">Reason</label>
            <select class="select" id="em-reason">
              ${["Assignment help", "Grade query", "Project advice", "Other"].map((r) => `<option ${m.reason === r ? "selected" : ""}>${r}</option>`).join("")}
            </select>
          </div>
          <div class="field"><label class="field-label">Description</label><textarea class="textarea" id="em-desc">${esc(m.description)}</textarea></div>
          <div class="btn-row">
            <button class="btn btn-secondary" id="em-cancel">Cancel</button>
            <button class="btn btn-primary" id="em-save">Save Changes</button>
          </div>
        `, false);
        document.getElementById("em-cancel").onclick = closeModal;
        document.getElementById("em-save").onclick = async () => {
          await api(`/api/meetings/${m.id}`, {
            method: "PUT",
            body: JSON.stringify({
              reason: document.getElementById("em-reason").value,
              description: document.getElementById("em-desc").value,
            }),
          });
          closeModal();
          toast("Meeting request updated.");
          loadScreenData("stu_meetings");
        };
      };
    });

    // Faculty Home & Requests
    const goSt = document.getElementById("fac-go-status");
    if (goSt) goSt.onclick = () => { state.statusDraft = null; navigate("fac_status"); };
    const openReqs = document.getElementById("fac-open-reqs");
    if (openReqs) openReqs.onclick = () => { state.history = []; navigate("fac_requests", false); };
    document.querySelectorAll("[data-fac-tab]").forEach((b) => {
      b.onclick = () => { state.facReqTab = b.dataset.facTab; render(); };
    });
    document.querySelectorAll("[data-fac-act]").forEach((b) => {
      b.onclick = async () => {
        const reqId = b.dataset.reqId;
        const act = b.dataset.facAct;
        const reloadTarget = state.screen === "fac_requests" ? "fac_requests" : "fac_home";
        await api(`/api/faculty/requests/${reqId}/respond`, { method: "POST", body: JSON.stringify({ action: act }) });
        toast(
          act === "accept" ? "Request accepted — student notified." : "Request declined.",
          "info",
          "Undo",
          async () => {
            await api(`/api/faculty/requests/${reqId}/respond`, { method: "POST", body: JSON.stringify({ action: "undo" }) });
            loadScreenData(reloadTarget);
          }
        );
        loadScreenData(reloadTarget);
      };
    });
    document.querySelectorAll("[data-fac-suggest]").forEach((b) => {
      b.onclick = () => {
        const freeSlots = state.facHome?.free_slots || [];
        const reloadTarget = state.screen === "fac_requests" ? "fac_requests" : "fac_home";
        openModal(`
          <h2 class="h2">Suggest Alternate Slot</h2>
          <p class="caption">Choose one of your open timetable slots or type a custom time:</p>
          <div class="chip-row">
            ${freeSlots.map((s) => `<button class="chip" data-pick-sugg="${esc(s.slot_label)}">${esc(s.slot_label)}</button>`).join("")}
          </div>
          <div class="field"><label class="field-label">Or custom slot</label><input class="input" id="sugg-custom" placeholder="e.g., Thu 2:00 PM" /></div>
          <div class="btn-row">
            <button class="btn btn-secondary" id="sugg-close">Cancel</button>
            <button class="btn btn-primary" id="sugg-send">Send Suggestion</button>
          </div>
        `, false);
        document.querySelectorAll("[data-pick-sugg]").forEach((c) => {
          c.onclick = () => { document.getElementById("sugg-custom").value = c.dataset.pickSugg; };
        });
        document.getElementById("sugg-close").onclick = closeModal;
        document.getElementById("sugg-send").onclick = async () => {
          const val = document.getElementById("sugg-custom").value.trim();
          if (!val) return toast("Pick or type a slot first.", "error");
          await api(`/api/faculty/requests/${b.dataset.facSuggest}/respond`, {
            method: "POST",
            body: JSON.stringify({ action: "suggest", suggested_slot: val }),
          });
          closeModal();
          toast(`Suggested ${val} to student.`);
          loadScreenData(reloadTarget);
        };
      };
    });

    // Faculty Update Status
    document.querySelectorAll("[data-status-opt]").forEach((c) => {
      c.onclick = () => {
        state.statusDraft.status = c.dataset.statusOpt;
        state.statusDraft.dirty = true;
        render();
      };
    });
    const stFree = document.getElementById("st-free");
    if (stFree) stFree.oninput = (e) => { state.statusDraft.expected_free_time = e.target.value; state.statusDraft.dirty = true; };
    const stNote = document.getElementById("st-note");
    if (stNote) stNote.oninput = (e) => { state.statusDraft.status_note = e.target.value; state.statusDraft.dirty = true; };
    const stRoom = document.getElementById("st-room");
    if (stRoom) stRoom.oninput = (e) => { state.statusDraft.room = e.target.value; state.statusDraft.dirty = true; };
    const stOh = document.getElementById("st-oh");
    if (stOh) stOh.oninput = (e) => { state.statusDraft.office_hours = e.target.value; state.statusDraft.dirty = true; };
    const stShow = document.getElementById("st-show-room");
    if (stShow) stShow.onclick = () => { state.statusDraft.show_room = !state.statusDraft.show_room; state.statusDraft.dirty = true; render(); };
    const stSave = document.getElementById("st-save");
    if (stSave) {
      stSave.onclick = async () => {
        await api("/api/faculty/status", { method: "POST", body: JSON.stringify(state.statusDraft) });
        const savedStatus = state.statusDraft.status;
        state.statusDraft = null;
        toast(`Status updated to ${savedStatus}.`);
        navigate("fac_home", false);
      };
    }

    // Faculty Schedule
    document.querySelectorAll("[data-sch-day]").forEach((b) => {
      b.onclick = () => { state.facDayFilter = b.dataset.schDay; render(); };
    });
    const schRem = document.getElementById("sch-rem-toggle");
    if (schRem) {
      schRem.onclick = async () => {
        const next = !state.facSchedule.post_lecture_reminder;
        await api("/api/faculty/schedule/reminder", { method: "POST", body: JSON.stringify({ enabled: next }) });
        state.facSchedule.post_lecture_reminder = next;
        toast(`Post-lecture reminders ${next ? "ON" : "OFF"}.`);
        render();
      };
    }
    document.querySelectorAll("[data-sch-toggle]").forEach((b) => {
      b.onclick = async () => {
        await api("/api/faculty/schedule/toggle", { method: "POST", body: JSON.stringify({ slot_id: Number(b.dataset.schToggle) }) });
        toast("Timetable slot updated.");
        loadScreenData("fac_schedule");
      };
    });
    document.querySelectorAll("[data-sch-del]").forEach((b) => {
      b.onclick = async () => {
        try {
          await api(`/api/faculty/schedule/${b.dataset.schDel}`, { method: "DELETE" });
          toast("Slot removed from timetable.");
          loadScreenData("fac_schedule");
        } catch (e) { toast(e.message, "error"); }
      };
    });
    const schAdd = document.getElementById("sch-add-btn");
    if (schAdd) {
      schAdd.onclick = () => {
        openModal(`
          <h2 class="h2">Add Timetable Slot</h2>
          <div class="field"><label class="field-label">Day</label>
            <select class="select" id="ns-day"><option>Mon</option><option>Tue</option><option>Wed</option><option>Thu</option><option>Fri</option><option>Sat</option></select>
          </div>
          <div class="field"><label class="field-label">Time</label><input class="input" id="ns-time" placeholder="e.g., 3:30 PM" /></div>
          <div class="field"><label class="field-label">Type</label>
            <select class="select" id="ns-type"><option>Office Hours</option><option>Lecture</option><option>Busy</option></select>
          </div>
          <div class="field"><label class="field-label">Room</label><input class="input" id="ns-room" value="${esc(state.facHome?.profile?.room || "")}" placeholder="e.g., Room 204" /></div>
          <div class="btn-row">
            <button class="btn btn-secondary" id="ns-cancel">Cancel</button>
            <button class="btn btn-primary" id="ns-save">Add Slot</button>
          </div>
        `, false);
        document.getElementById("ns-cancel").onclick = closeModal;
        document.getElementById("ns-save").onclick = async () => {
          try {
            await api("/api/faculty/schedule/add", {
              method: "POST",
              body: JSON.stringify({
                day_label: document.getElementById("ns-day").value,
                time_label: document.getElementById("ns-time").value,
                block_type: document.getElementById("ns-type").value,
                room: document.getElementById("ns-room").value,
              }),
            });
            closeModal();
            toast("Slot added to timetable.");
            loadScreenData("fac_schedule");
          } catch (e) { toast(e.message, "error"); }
        };
      };
    }

    // Faculty More & Tasks
    const privRoom = document.getElementById("priv-room");
    if (privRoom) {
      privRoom.onclick = async () => {
        const p = state.facHome.profile;
        await api("/api/faculty/privacy", { method: "POST", body: JSON.stringify({ show_room: !p.show_room, allow_visitors: !!p.allow_visitors }) });
        toast(!p.show_room ? "Office room visible." : "Office room hidden from student profiles.");
        loadScreenData("fac_more");
      };
    }
    const privVis = document.getElementById("priv-visitors");
    if (privVis) {
      privVis.onclick = async () => {
        const p = state.facHome.profile;
        await api("/api/faculty/privacy", { method: "POST", body: JSON.stringify({ show_room: !!p.show_room, allow_visitors: !p.allow_visitors }) });
        toast(!p.allow_visitors ? "Visitor requests enabled." : "Visitor requests paused.");
        loadScreenData("fac_more");
      };
    }
    const newTaskBtn = document.getElementById("fac-new-task");
    if (newTaskBtn) {
      newTaskBtn.onclick = () => openTaskEditorModal(null);
    }
    document.querySelectorAll("[data-fac-edit-task]").forEach((b) => {
      b.onclick = () => {
        const t = state.facTasks.find((x) => x.id === Number(b.dataset.facEditTask));
        if (t) openTaskEditorModal(t);
      };
    });
    document.querySelectorAll("[data-fac-del-task]").forEach((b) => {
      b.onclick = async () => {
        await api(`/api/faculty/tasks/${b.dataset.facDelTask}`, { method: "DELETE" });
        toast("TA task deleted.");
        loadScreenData("fac_more");
      };
    });
    const facProfBtn = document.getElementById("fac-open-profile");
    if (facProfBtn) facProfBtn.onclick = () => navigate("profile");
    const facOutBtn = document.getElementById("fac-logout-btn");
    if (facOutBtn) facOutBtn.onclick = openLogoutDialog;

    // TA Home & Tasks
    const taPend = document.getElementById("ta-tile-pending");
    if (taPend) taPend.onclick = () => { state.taFilter = "Not completed"; navigate("ta_tasks"); };
    const taDone = document.getElementById("ta-tile-done");
    if (taDone) taDone.onclick = () => { state.taFilter = "Done"; navigate("ta_tasks"); };
    const taAll = document.getElementById("ta-view-all");
    if (taAll) taAll.onclick = () => { state.taFilter = "All"; navigate("ta_tasks"); };
    document.querySelectorAll("[data-ta-filter]").forEach((b) => {
      b.onclick = () => { state.taFilter = b.dataset.taFilter; render(); };
    });
    document.querySelectorAll("[data-open-task]").forEach((el) => {
      el.onclick = () => {
        const t = (state.taHome?.tasks || []).find((x) => x.id === Number(el.dataset.openTask));
        if (t) { state.selectedTask = t; navigate("ta_task_detail"); }
      };
    });
    const taProg = document.getElementById("ta-set-progress");
    if (taProg) taProg.onclick = () => updateTaTaskStatus("In Progress");
    const taSetDone = document.getElementById("ta-set-done");
    if (taSetDone) {
      taSetDone.onclick = () => updateTaTaskStatus(state.selectedTask.status === "Done" ? "Not completed" : "Done");
    }

    // Messages & Chat
    const msgSearch = document.getElementById("msg-search");
    if (msgSearch) {
      msgSearch.oninput = (e) => { state.msgQuery = e.target.value; render(); document.getElementById("msg-search").focus(); };
    }
    document.querySelectorAll("[data-open-chat]").forEach((el) => {
      el.onclick = () => { state.activePeerId = Number(el.dataset.openChat); navigate("chat"); };
    });
    document.querySelectorAll("[data-quick-msg]").forEach((b) => {
      b.onclick = () => sendChat(b.dataset.quickMsg);
    });
    const chatSend = document.getElementById("chat-send");
    if (chatSend) {
      chatSend.onclick = () => sendChat(document.getElementById("chat-input").value);
    }
    const chatInp = document.getElementById("chat-input");
    if (chatInp) {
      chatInp.onkeydown = (e) => { if (e.key === "Enter") sendChat(chatInp.value); };
    }
    const chatScroll = document.getElementById("chat-scroll");
    if (chatScroll) chatScroll.scrollTop = chatScroll.scrollHeight;

    // Notifications
    const readAll = document.getElementById("notif-read-all");
    if (readAll) {
      readAll.onclick = async () => {
        await api("/api/notifications/read-all", { method: "POST" });
        await refreshMe();
        loadScreenData("notifications");
      };
    }

    // Profile
    const picInp = document.getElementById("prof-pic-input");
    if (picInp) {
      picInp.onchange = (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          const img = new Image();
          img.onload = async () => {
            const canvas = document.createElement("canvas");
            const size = 160;
            canvas.width = size;
            canvas.height = size;
            const ctx = canvas.getContext("2d");
            const min = Math.min(img.width, img.height);
            ctx.drawImage(img, (img.width - min) / 2, (img.height - min) / 2, min, min, 0, 0, size, size);
            const dataUrl = canvas.toDataURL("image/jpeg", 0.8);
            await api("/api/profile/update", { method: "POST", body: JSON.stringify({ avatar_data: dataUrl }) });
            toast("Profile photo updated.");
            loadScreenData("profile");
          };
          img.src = reader.result;
        };
        reader.readAsDataURL(file);
      };
    }
    const profEdit = document.getElementById("prof-edit-btn");
    if (profEdit) {
      profEdit.onclick = () => {
        const u = state.user;
        openModal(`
          <h2 class="h2">Edit Profile</h2>
          <div class="field"><label class="field-label">Full Name</label><input class="input" id="ep-name" value="${esc(u.name)}" /></div>
          <div class="field"><label class="field-label">Department</label><input class="input" id="ep-dept" value="${esc(u.department)}" /></div>
          <div class="field"><label class="field-label">University</label><input class="input" id="ep-uni" value="${esc(u.university)}" /></div>
          <div class="btn-row">
            <button class="btn btn-secondary" id="ep-cancel">Cancel</button>
            <button class="btn btn-primary" id="ep-save">Save</button>
          </div>
        `, false);
        document.getElementById("ep-cancel").onclick = closeModal;
        document.getElementById("ep-save").onclick = async () => {
          try {
            await api("/api/profile/update", {
              method: "POST",
              body: JSON.stringify({
                name: document.getElementById("ep-name").value,
                department: document.getElementById("ep-dept").value,
                university: document.getElementById("ep-uni").value,
              }),
            });
            closeModal();
            toast("Profile updated.");
            loadScreenData("profile");
          } catch (e) { toast(e.message, "error"); }
        };
      };
    }
    const swNotif = document.getElementById("prof-notify-sw");
    if (swNotif) {
      swNotif.onclick = async () => {
        const res = await api("/api/profile/preferences", { method: "POST", body: JSON.stringify({ notify_enabled: !state.user.notify_enabled }) });
        state.user.notify_enabled = res.notify_enabled;
        toast(`Notifications ${res.notify_enabled ? "enabled" : "muted"}.`);
        render();
      };
    }
    const swTa = document.getElementById("prof-switch-ta");
    if (swTa) {
      swTa.onclick = () => switchWorkspace(state.user.active_role === "ta" ? "student" : "ta");
    }
    const faqBtn = document.getElementById("prof-faq-btn");
    if (faqBtn) {
      faqBtn.onclick = () => {
        openModal(`
          <h2 class="h2">Help & Privacy FAQ</h2>
          <p style="margin:0;font-size:15px"><strong>Room Privacy:</strong> Faculty can toggle office-room visibility anytime from Status or More settings.</p>
          <p style="margin:0;font-size:15px"><strong>Booking:</strong> Only open, unbooked slots can be selected.</p>
          <p style="margin:0;font-size:15px"><strong>Academic Messaging:</strong> Quick replies keep communication concise without sharing personal phone numbers.</p>
          <button class="btn btn-primary btn-full" id="faq-close">Close</button>
        `);
        document.getElementById("faq-close").onclick = closeModal;
      };
    }
    const logOutBtn = document.getElementById("prof-logout-btn");
    if (logOutBtn) logOutBtn.onclick = openLogoutDialog;
  }

  function openLogoutDialog() {
    openModal(`
      <h2 class="h2">Log out of TFINDER?</h2>
      <p class="caption" style="font-size:15px">You will need to sign in again to receive availability and meeting alerts.</p>
      <div class="btn-row">
        <button class="btn btn-secondary" id="lo-keep">Keep Signed In</button>
        <button class="btn btn-danger" id="lo-yes">Log out</button>
      </div>
    `);
    document.getElementById("lo-keep").onclick = closeModal;
    document.getElementById("lo-yes").onclick = async () => {
      closeModal();
      await api("/api/auth/logout", { method: "POST" });
      state.user = null;
      state.history = [];
      state.loginEmailPrefill = undefined;
      state.screen = "login";
      render();
    };
  }

  function openTaskEditorModal(existing) {
    const tas = state.facHome?.tas || [];
    if (!tas.length && !existing) {
      openModal(`
        <h2 class="h2">No TAs Registered Yet</h2>
        <p class="caption" style="font-size:15px">No Teaching Assistant accounts exist yet. Once a TA creates an account, you can assign tasks to them here.</p>
        <button class="btn btn-primary btn-full" id="tk-empty-ok">Got it</button>
      `);
      document.getElementById("tk-empty-ok").onclick = closeModal;
      return;
    }
    openModal(`
      <h2 class="h2">${existing ? "Edit TA Task" : "Assign TA Task"}</h2>
      <div class="field"><label class="field-label">Teaching Assistant</label>
        <select class="select" id="tk-ta">
          ${tas.map((t) => `<option value="${t.id}" ${existing?.ta_id === t.id ? "selected" : ""}>${esc(t.name)} (${esc(t.roll_or_id)})</option>`).join("")}
        </select>
      </div>
      <div class="field"><label class="field-label">Course</label><input class="input" id="tk-course" value="${esc(existing?.course || "")}" placeholder="e.g., CS3014 • Section 5F" /></div>
      <div class="field"><label class="field-label">Task Title</label><input class="input" id="tk-title" value="${esc(existing?.title || "")}" placeholder="e.g., Grade Quiz 3 scripts" /></div>
      <div class="field"><label class="field-label">Due Date / Time</label><input class="input" id="tk-due" value="${esc(existing?.due_label || "")}" placeholder="e.g., Tomorrow, 5:00 PM" /></div>
      <div class="field"><label class="field-label">Instructions</label><textarea class="textarea" id="tk-inst">${esc(existing?.instructions || "")}</textarea></div>
      <div class="btn-row">
        <button class="btn btn-secondary" id="tk-cancel">Cancel</button>
        <button class="btn btn-primary" id="tk-save">${existing ? "Save Changes" : "Assign Task"}</button>
      </div>
    `, false);
    document.getElementById("tk-cancel").onclick = closeModal;
    document.getElementById("tk-save").onclick = async () => {
      try {
        const payload = {
          ta_id: Number(document.getElementById("tk-ta").value),
          course: document.getElementById("tk-course").value,
          title: document.getElementById("tk-title").value,
          due_label: document.getElementById("tk-due").value,
          instructions: document.getElementById("tk-inst").value,
        };
        if (existing) {
          await api(`/api/faculty/tasks/${existing.id}`, { method: "PUT", body: JSON.stringify(payload) });
          toast("Task updated.");
        } else {
          await api("/api/faculty/tasks", { method: "POST", body: JSON.stringify(payload) });
          toast("Task assigned to TA.");
        }
        closeModal();
        loadScreenData("fac_more");
      } catch (e) { toast(e.message, "error"); }
    };
  }

  async function updateTaTaskStatus(newStatus) {
    const prevStatus = state.selectedTask.status;
    const prevNote = state.selectedTask.completion_note;
    const note = document.getElementById("ta-note")?.value ?? "";
    await api(`/api/ta/tasks/${state.selectedTask.id}/status`, {
      method: "POST",
      body: JSON.stringify({ status: newStatus, completion_note: note }),
    });
    state.selectedTask.status = newStatus;
    state.selectedTask.completion_note = note;
    render();
    toast(
      `Task marked as ${newStatus}.`,
      "info",
      "Undo",
      async () => {
        await api(`/api/ta/tasks/${state.selectedTask.id}/status`, {
          method: "POST",
          body: JSON.stringify({ status: prevStatus, completion_note: prevNote }),
        });
        state.selectedTask.status = prevStatus;
        state.selectedTask.completion_note = prevNote;
        toast(`Reverted to ${prevStatus}.`);
        render();
      },
      5000
    );
  }

  async function sendChat(text) {
    const body = (text || "").trim();
    if (!body) return;
    try {
      await api(`/api/messages/${state.activePeerId}`, { method: "POST", body: JSON.stringify({ body }) });
      loadScreenData("chat");
    } catch (e) { toast(e.message, "error"); }
  }

  async function switchWorkspace(role) {
    try {
      await api("/api/auth/switch-role", { method: "POST", body: JSON.stringify({ role }) });
      await refreshMe();
      state.history = [];
      toast(`Switched to ${role === "ta" ? "TA" : "Student"} workspace.`);
      navigate(defaultHomeForRole(), false);
    } catch (e) { toast(e.message, "error"); }
  }

  async function boot() {
    await refreshMe();
    if (state.user) {
      navigate(defaultHomeForRole(), false);
    } else {
      render();
    }
  }

  boot();
})();
