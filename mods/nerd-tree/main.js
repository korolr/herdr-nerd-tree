// herdr-nerd-tree — the spaces sidebar as a tree: each space with its tabs under
// it, worktrees under their checkout, grouped by machine when more than one is
// known. After a space's name, the repo its first terminal is in now, only where
// unusual: branch, ahead/behind. Click to switch, right-click for its menu, drag
// to reorder; or take the keyboard (cmd-shift-e) and walk it with vim keys.
//
// MODIFIED FILE (Apache-2.0, section 4b). Based on Herdr's shipped `spaces` mod
// (herdr-app 0.1.21, Apache-2.0); first made from 0.1.13 by way of
// Nagell/herdr-nested-tabs at 6b7b1db (Apache-2.0). Changed here: the agent
// details and the scripts that read them from Claude Code's and Codex's session
// files every 5 s are removed; status and fold arrows moved to the row's right
// end; tabs (and an opened tab's terminals) listed under their space, named as
// Herdr's tab bar names them; keyboard navigation added. See README.md, "What
// changed from upstream".

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { spaces, machines, panes, agents, run, openOverlay, exec, hc, theme, shared, setShared, watchFolder, window, layout, nextCommand } from "herdr";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// Where a space is now: its first terminal's live folder, else where it was made.
// `ps`: panes(), read once by the caller (each read copies every pane).
function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}
const rowHeight = ({ tree }) => (tree ? 28 : 30);
// Left offsets inside a row, so a child's icon sits under its parent's avatar.
const CHEVRON = 18;
const LEAD_GAP = 5;
const TREE_INDENT = CHEVRON + LEAD_GAP;
const ROW_PAD = 8;
// (Upstream keeps a status column at the left of every row and a fold-arrow
// column before every tab's icon, empty on most rows. Here the
// status and the tab's fold arrow sit at the row's right end, in fixed slots
// so they line up, and a tab's icon sits right under its space's avatar.)
const ICON_GAP = 7; // a tab or pane row's gap between icon and name
// A tab with no terminal and no program icon (a file opened from Files or Changes).
const FILE = { icon: "mods/files/file.svg", tint: true };
const RAIL_CELL = 32;
// A space's name and its git tail never shrink below this, so a short one ("api")
// stays readable instead of turning into an ellipsis next to a long branch.
const SIDE_MIN = 48;
const railCell = (el) => h_flex().flex_none().justify_center().child(el);
const where = (s, ps) => JSON.stringify([s.machine ?? null, place(s, ps)]);
const base = (path) => path.replace(/\/+$/, "").split("/").pop();
// A repo's name from its git folder: the folder holding .git, a bare repo's own
// name, or the folder holding a hidden bare repo (<project>/.bare).
const repoName = (common) => {
  if (common.endsWith("/.git")) return base(common.slice(0, -5));
  const own = base(common);
  return own === ".bare" ? base(common.slice(0, -own.length - 1)) : own.replace(/\.git$/, "");
};
// Changes made outside Herdr (an editor's save, a commit in another app): looked
// for this often, in repos the list shows, while the window is in front.
const FALLBACK = 60000;
// Places looked at together (two git runs each). All at once, a few hundred spaces
// run out of the app's open files (256 when started from the Dock on macOS) or
// past a machine core's 16 running execs, and those spaces wait for FALLBACK.
const AT_ONCE = 6;

// Both runs, finished: a place isn't done while one of its runs still holds a slot.
async function both(a, b) {
  const done = await Promise.allSettled([a, b]);
  const failed = done.find((d) => d.status === "rejected");
  if (failed) throw failed.reason;
  return done.map((d) => d.value);
}

// What a stored color name looks like on an avatar (the same in every mod
// that draws space avatars): one strong color per hue, light and dark alike.
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };

// Same as Herdr's tabs and agents mods: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();

// A tab's name, as Herdr's tab bar shows it (herdr-app 0.1.16 and later): one Herdr
// named (unnamed, or after its program) follows its agent's live title; a name the
// person gave stays. An unnamed tab's own name is only its number ("1").
function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}
// Keep the whole leading emoji in the avatar (same rule in spaces and picker).
// Newer pictographs such as 🖥 may be drawn as emoji without VS16. A trailing
// selector, modifier or joiner can signal that we matched only part of a glyph.
const EMOJI = /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;
function spaceAvatar(name) {
  return EMOJI.exec(name)?.[0] ?? ([...name][0]?.toUpperCase() ?? "?");
}

// A space speaks up only when something in it needs you.
export function glyph(status) {
  return status === "blocked" || status === "done" ? "●" : "·";
}

export function tone(t, status) {
  return t[status] ?? t.unknown;
}

export default class Spaces extends View {
  init(_props, cx) {
    this.git = {}; // where() -> { name, branch, ahead, behind, repo, linked }, null: not a repo
    this.checked = {}; // where() -> when it was last looked at
    this.unsure = new Set(); // where()s git couldn't answer for (a machine away)
    this.pending = new Set(); // where()s to look at next
    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.ready = {}; // machine -> its layout was readable at the last look
    this.at = {}; // space -> its where() at the last look
    this.watching = new Map(); // local repos' pending folder watches
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.pressed = null;
    this.over = null;
    this.tabPressed = null;
    this.tabOver = null;
    this.hovered = null; // row under the pointer ("space-<id>" / "tab-<id>"): shows its + or ×
    const saved = (key) => {
      try { const v = JSON.parse(localStorage.getItem(key) ?? "[]"); return new Set(Array.isArray(v) ? v : []); } catch { return new Set(); }
    };
    this.tabsFolded = saved("tabs.folded");
    this.tabsOpened = saved("tabs.opened"); // tabs showing their terminals
    this.activeAt = -1; // the shown row's place among the list's children, -1 when not drawn (see render)
    this.machines = [];
    try {
      this.reconnecting = JSON.parse(localStorage.getItem("machines.reconnecting") ?? "{}");
      if (!this.reconnecting || typeof this.reconnecting !== "object" || Array.isArray(this.reconnecting)) this.reconnecting = {};
      for (const state of Object.values(this.reconnecting)) state.busy = false;
    } catch { this.reconnecting = {}; }
    try { this.folded = new Set(JSON.parse(localStorage.getItem("machines.folded") ?? "[]")); } catch { this.folded = new Set(); }
    this.refreshMachines(cx);
    cx.timer.every(15000, cx => this.refreshMachines(cx));
    // Refresh only when the refs could have changed (see `due`).
    cx.timer.every(250, (cx) => this.checkNew(cx));
    // The keyboard: mod.json says "focusable", so pane.go from the leftmost
    // pane lands here, and so does the nerd-tree.focus key.
    // Both arrive as "focus".
    this.handle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.cursor = null; // the row key under the keyboard: space-…, tab-…, pane-…
    this.nav = []; // the rows the cursor walks, in screen order (rebuilt every render)
    cx.spawn(async (cx) => {
      for (;;) {
        if ((await nextCommand()) === "focus") this.enter();
        cx.notify();
      }
    });
  }

  // Take the keyboard, the cursor on what is shown now: the active tab, or
  // its space when that space's tabs are folded.
  enter() {
    const w = spaces().find((s) => s.active);
    const c = w?.tabs?.find((x) => x.active);
    this.cursor = w && this.tabsOpen(w) && c ? `tab-${c.id}` : w ? `space-${w.id}` : null;
    this.handle.focus();
  }

  // Give the keyboard back to the terminals.
  leave() {
    run("pane.go", { direction: "right" });
  }

  // Remember a row for the cursor; returns the row, so a builder can end with it.
  navAdd(key, item, el) {
    this.navRows.push({ key, item, el });
    return el;
  }

  cursorOn(key) {
    return this.focused && this.cursor === key;
  }

  // Run what a row stands for. `stay`: keep the keyboard in the sidebar.
  activate(item, stay) {
    const { w, c, p } = item;
    if (!w.active) run("space.select", { id: w.id });
    if (c && !c.active) run("tab.select", { id: c.id });
    if (p) run("pane.focus", { pane: p.pane });
    else if (!stay) this.leave();
    if (stay) this.handle.focus();
  }

  key(e, cx) {
    const at = this.nav.findIndex((n) => n.key === this.cursor);
    const cur = this.nav[at];
    const go = (i) => {
      const n = this.nav[Math.max(0, Math.min(this.nav.length - 1, i))];
      if (!n) return;
      this.cursor = n.key;
      if (n.index >= 0) this.scroll.scroll_to_item(n.index);
    };
    const k = e.key, shift = e.modifiers?.shift;
    if (k === "j" || k === "down") go(at + 1);
    else if (k === "k" || k === "up") go(at - 1);
    else if (k === "g" && !shift) go(0);
    else if (k === "G" || (k === "g" && shift)) go(this.nav.length - 1);
    else if (k === "escape" || k === "q") return (cx.stop_propagation(), this.leave());
    else if (!cur) return;
    else if (k === "enter") return (cx.stop_propagation(), this.activate(cur.item, false));
    else if (k === "space") this.activate(cur.item, true);
    else if (k === "l" || k === "right") {
      const { kind, w, c } = cur.item;
      if (kind === "space" && !this.tabsOpen(w)) this.toggleTabs(w);
      else if (kind === "space") go(at + 1);
      else if (kind === "tab" && cur.item.several && !this.tabsOpened.has(c.id)) this.toggleTab(c.id);
    } else if (k === "h" || k === "left") {
      const { kind, w, c } = cur.item;
      if (kind === "pane") this.cursor = `tab-${c.id}`;
      else if (kind === "tab" && this.tabsOpened.has(c.id)) this.toggleTab(c.id);
      else if (kind === "tab") this.cursor = `space-${w.id}`;
      else if (kind === "space" && this.tabsOpen(w)) this.toggleTabs(w);
    } else return;
    cx.stop_propagation();
    cx.notify();
  }

  checkNew(cx) {
    const now = Date.now();
    const sp = spaces();
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const due = this.due(now, sp, panes());
    if (due.size) this.refreshGit(due, cx);
    if (sp.some((s) => !this.shown.has(s.id)) || this.orderingDue(now)) cx.notify();
  }

  // Places whose git could have changed: new ones (a new space, a cd), where a
  // command or an agent's turn just ended (a checkout, a commit, edits), those on
  // a machine that is back, and repos in view whose fallback is due.
  due(now, sp, ps) {
    // Moved there: what it knew of that place may be old.
    const at = {};
    for (const s of sp) at[s.id] = where(s, ps);
    const keys = new Set(Object.values(at).filter((k) => JSON.parse(k)[1]));
    for (const k of Object.keys(this.git)) if (!keys.has(k)) {
      delete this.git[k];
      delete this.checked[k];
      this.unsure.delete(k);
    }
    const repos = new Set(Object.values(this.git).filter(Boolean).map((g) => g.repo));
    for (const [repo, pending] of this.watching) if (!repos.has(JSON.stringify([null, repo]))) {
      this.watching.delete(repo);
      pending.cancel();
    }
    const due = new Set([...keys].filter((k) => !(k in this.git)));
    for (const [id, k] of Object.entries(at)) if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    this.at = at;
    const spaceOf = {};
    for (const s of sp) for (const t of s.tabs ?? []) spaceOf[t.id] = s;
    const busy = {};
    for (const p of ps) {
      if (!p.terminal || !spaceOf[p.tab]) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) this.sameRepo(at[spaceOf[p.tab].id], keys).forEach((k) => due.add(k));
    }
    this.busy = busy;
    for (const m of machines()) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) for (const k of keys) if (JSON.parse(k)[0] === m.name) due.add(k);
      this.ready[m.name] = ready;
    }
    if (window().active) {
      for (const k of keys) {
        const asks = this.git[k] || this.unsure.has(k);
        if (asks && !this.folded.has(JSON.parse(k)[0]) && now - (this.checked[k] ?? 0) > FALLBACK) due.add(k);
      }
    }
    return due;
  }

  // `key` and the other places in its repo (a commit there moves their ahead/behind).
  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  refreshMachines(cx) {
    cx.spawn(async cx => {
      try { const r = await hc(["machine", "ls", "--json"]); if (r.code === 0) this.machines = (JSON.parse(r.stdout).machines ?? []).filter((m) => !m.temporary); } catch {}
      cx.notify();
    });
  }

  rebuilt(machine) {
    return machine?.state === "unreachable" && /^a different core answers there \("[^"]+"\)$/.test(machine.why ?? "");
  }

  reconnect(machine, cx) {
    const name = machine.name;
    if (this.reconnecting[name]?.busy) return;
    const state = this.reconnecting[name] ??= { machine, removed: false };
    state.busy = true;
    state.error = null;
    localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
    cx.notify();
    cx.spawn(async cx => {
      try {
        const ask = async args => {
          const r = await hc([...args, "--json"]);
          if (r.code !== 0) {
            let error;
            try { error = JSON.parse(r.stdout || r.stderr).error?.message; } catch {}
            throw new Error(error || r.stderr || r.stdout || "Couldn't connect.");
          }
        };
        if (!state.removed) {
          await ask(["machine", "rm", name]);
          state.removed = true;
          localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
        }
        const args = ["machine", "add"];
        if (machine.via) args.push("--via", machine.target);
        else args.push(machine.target);
        args.push("--name", name);
        if (machine.session) args.push("--session", machine.session);
        if (machine.temporary) args.push("--temp");
        await ask(args);
        this.folded.delete(name);
        localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
        delete this.reconnecting[name];
      } catch (e) {
        state.error = String(e.message ?? e);
        state.busy = false;
      }
      localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
      this.refreshMachines(cx);
      cx.notify();
    });
  }

  // One look at a time, each place once however often it was asked for meanwhile.
  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const keys = [...this.pending];
        this.pending.clear();
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(AT_ONCE, keys.length) }, async () => {
          while (next < keys.length) await this.check(keys[next++], cx);
        }));
      }
      this.refreshing = false;
      cx.notify();
    });
  }

  // One place's git: branch, ahead/behind, its repo.
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    try {
      // Ref-only reads avoid scanning the worktree or waking its index watch.
      // Two reads: a folder name may itself contain a newline.
      const [r, common] = await both(
        exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], { cwd, on }),
        exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on }),
      );
      if (r.code !== 0 || common.code !== 0) {
        // Only git's own "no" is remembered as no repo; anything else is asked again.
        if (!/not a git repository/i.test(r.code !== 0 ? r.stderr : common.stderr)) {
          this.unsure.add(key);
          this.git[key] ??= null;
        } else this.git[key] = null;
        return;
      }
      // The repo's own .git folder names it; a worktree's top differs from it.
      const top = r.stdout.replace(/\n$/, ""), repo = common.stdout.replace(/\n$/, "");
      const [branch, counts] = await both(
        exec("git", ["symbolic-ref", "-q", "HEAD"], { cwd, on }),
        exec("git", ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"], { cwd, on }),
      );
      const name = repoName(repo);
      const [ahead, behind] = counts.code === 0 ? counts.stdout.trim().split(/\s+/).map(Number) : [0, 0];
      const info = { name, branch: branch.code === 0 ? branch.stdout.trim().replace(/^refs\/heads\//, "") : "(detached)", ahead, behind, repo: JSON.stringify([on, repo]), linked: repo !== `${top}/.git` };
      this.git[key] = info;
      if (!on) this.watch(repo, cx);
    } catch {
      // Couldn't ask (the machine is away): keep what it showed, look again later.
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    const pending = watchFolder(repo);
    this.watching.set(repo, pending);
    cx.spawn(async (cx) => {
      let current = pending;
      try {
        for (;;) {
          await current;
          if (this.watching.get(repo) !== current) return;
          const mine = JSON.stringify([null, repo]);
          const keys = Object.keys(this.git).filter((k) => this.git[k]?.repo === mine);
          if (!keys.length) break;
          this.refreshGit(keys, cx);
          current = watchFolder(repo);
          this.watching.set(repo, current);
        }
      } catch {}
      if (this.watching.get(repo) === current) this.watching.delete(repo);
    });
  }

  menu(w) {
    // A popup is as tall as its items; height is only the most.
    openOverlay({ mod: "menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: w.id } } });
  }

  orderingDue(now) {
    return this.ordering && now - this.ordering.at >= 1000
      && this.ordering.machines.every(name => machines().some(m => m.name === name && m.layout === "ready"));
  }

  // Spaces in order, each worktree space moved under its main checkout's.
  ordered() {
    const sp = spaces(), ps = panes();
    const ready = (w) => this.shown.has(w.id) || where(w, ps) in this.git || Date.now() - (this.born[w.id] ??= Date.now()) > 1500;
    for (const w of sp) if (!this.shown.has(w.id) && ready(w)) this.shown.add(w.id);
    const list = sp.map((w, i) => ({ w, i, g: this.git[where(w, ps)] ?? null }));
    const mains = new Set(list.filter((r) => r.g && !r.g.linked).map((r) => r.g.repo));
    const nested = (r) => r.g?.linked && mains.has(r.g.repo);
    const out = [];
    const placed = new Set(); // repos whose worktrees are listed (under the first of its spaces)
    for (const r of list) {
      if (nested(r)) continue;
      out.push({ ...r, tree: null });
      if (!r.g || r.g.linked || placed.has(r.g.repo)) continue;
      placed.add(r.g.repo);
      const kids = list.filter((k) => nested(k) && k.g.repo === r.g.repo);
      kids.forEach((k, n) => out.push({ ...k, tree: n === kids.length - 1 ? "└─" : "├─" }));
    }
    // Simulate the batch so later indexes include earlier moves. An attempted
    // write can lose a sync conflict: allow the echo to settle before retrying.
    const order = sp.map(w => w.id);
    const target = out.map(r => r.w.id);
    const key = JSON.stringify([order, target, machines()]);
    if (order.every((id, i) => id === target[i])) {
      this.ordering = null;
    } else if (this.ordering?.key !== key || this.orderingDue(Date.now())) {
      const moved = new Set();
      this.ordering = { key, at: Date.now(), machines: [] };
      for (let i = 0; i < out.length; i++) {
        const from = order.indexOf(out[i].w.id);
        if (from === i) continue;
        run("space.move", { id: out[i].w.id, index: i + 1 });
        moved.add(out[i].w.machine ?? null);
        order.splice(i, 0, order.splice(from, 1)[0]);
      }
      this.ordering.machines = [...moved];
    }
    return out.filter(r => this.shown.has(r.w.id));
  }

  // The rows, under a header per machine once one isn't this computer.
  grouped(t, collapsed) {
    const rows = this.ordered();
    const ps = panes();
    const byPane = new Map(agents().map((a) => [a.pane, a]));
    const draw = (r) => (collapsed ? [this.compact(r, t)] : [this.row(r, t, ps, byPane), ...this.tabRows(r, t, ps, byPane)]);
    const remote = [...new Set([...rows.map(r => r.w.machine).filter(Boolean), ...this.machines.map(m => m.name), ...Object.keys(this.reconnecting)])].sort();
    const loading = m => {
      const layout = machines().find(k => k.name === m)?.layout;
      return layout === "loading" || (!layout && this.machines.some(k => k.name === m && k.state === "connected"))
        || spaces().some(s => (s.machine ?? null) === m && !this.shown.has(s.id));
    };
    const loadingRow = m => h_flex().id(`machine-loading-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).items_center().when(collapsed, el => el.justify_center()).text_size(12).text_color(t.dim).child(collapsed ? "…" : "Loading…");
    if (!remote.length) return loading(null) && !rows.length ? [loadingRow(null)] : rows.flatMap(draw);
    const machineNames = [null, ...remote];
    return machineNames.flatMap((m) => {
      const mine = rows.filter((r) => (r.w.machine ?? null) === m);
      const repair = this.reconnecting[m];
      const machine = this.machines.find(k => k.name === m) ?? repair?.machine;
      const connected = !m || machine?.state === "connected";
      const rebuilt = this.rebuilt(machine) || !!repair;
      const login = machine?.state === "needs_login" ? `hc machine login ${m}` : null;
      const folded = this.folded.has(m);
      const icon = svg(`mods/workspace-chrome/${m ? "server" : "monitor"}.svg`).size(13).flex_none();
      const badge = div().absolute().right(-3).bottom(-2).size(6).rounded(3).border_1().border_color(t.chrome).bg(connected ? t.ansi2 : t.dim);
      const head = h_flex().id(`machine-${m ?? "local"}`).h(26).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().text_size(11).text_color(t.dim)
        .when(collapsed, el => el.mt(4).w(RAIL_CELL).justify_center().rounded(6).tooltip(login ? `${m} needs a login: run ${login}. Click for Copy.` : m ? `${m} · ${connected ? "connected" : (machine?.state ?? "asleep").replace(/_/g, " ")}` : "This computer"))
        .cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => {
          if (collapsed && login) { run("app.settings", { section: "machines" }); return; }
          folded ? this.folded.delete(m) : this.folded.add(m);
          localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
          cx.notify();
        })
        .when(machine?.keeps_running_after_logout === false, el => el.child(div().id(`machine-logout-${m}`)
          .flex_none().text_color(t.blocked).tooltip("Agents stop when you disconnect. Click for the fix.")
          .on_click((_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "machine-add", kind: "dialog", width: 560 }); }).child("⚠")))
        .when(!collapsed, el => el.child(icon))
        .when(collapsed, el => el.child(div().relative().flex_none().child(icon).when(Boolean(m), el => el.child(badge))))
        .when(!collapsed, el => el.child(div().flex_1().truncate().child(m ?? "This computer"))
          .when(!connected && !rebuilt && !login, el => el.child(div().flex_none().child((machine?.state ?? "asleep").replace(/_/g, " "))))
          .when(rebuilt, el => el.child(h_flex().flex_none().gap(3).items_center()
            .child(div().max_w(140).truncate().child(repair?.error || "rebuilt ·"))
            .child(div().id(`machine-connect-${m}`).text_color(repair?.error ? t.blocked : t.muted)
              .hover(s => s.text_color(t.foreground))
              .tooltip(repair?.error || "This machine was rebuilt or replaced. Click to connect to the new one.")
              .on_click((_e, cx) => { cx.stop_propagation(); this.reconnect(machine, cx); })
              .child(repair?.busy ? "Connecting…" : "Connect"))))
          .when(connected, el => el.child(div().id(`machine-add-${m ?? "local"}`).flex_none().px(4).rounded(4).hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { cx.stop_propagation(); run("space.new", { machine: m ?? "" }); }).child("+")))
          .child(div().size(6).rounded(3).flex_none().bg(connected ? t.ansi2 : t.dim))
          .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none()));
      const empty = h_flex().id(`machine-new-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().rounded(7)
        .text_size(12).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => run("space.new", { machine: m ?? "" }))
        .when(collapsed, el => el.w(RAIL_CELL).rounded(6).justify_center().tooltip(`New space on ${m ?? "this computer"}`)
          .child(h_flex().size(18).rounded(5).border_1().border_color(t.dim).items_center().justify_center()
            .child(svg("mods/workspace-chrome/plus.svg").size(10))))
        .when(!collapsed, el => el.child(svg("mods/workspace-chrome/plus.svg").size(12)).child("New space there"));
      if (!collapsed && rebuilt) return [head];
      const cell = collapsed ? railCell : (el) => el;
      const guidance = !collapsed && login ? [v_flex().px(8).pb(6).gap(3).flex_none()
        .child(div().text_size(11).text_color(t.blocked).child("needs a login: run"))
        .child(h_flex().gap(5).items_center()
          .child(div().flex_1().min_w(0).truncate().tooltip(login).text_size(11).text_color(t.muted).child(login))
          .child(div().id(`machine-login-copy-${m}`).flex_none().px(5).py(2).rounded(4)
            .text_size(11).text_color(t.foreground).bg(t.raised).cursor_pointer().hover(s => s.bg(t.hover))
            .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(login); this.copiedLogin = login; cx.notify(); })
            .child(this.copiedLogin === login ? "Copied" : "Copy")))] : [];
      return [cell(head), ...guidance, ...(folded ? [] : mine.length ? mine.flatMap(draw) : [loading(m) ? loadingRow(m) : cell(empty)])];
    });
  }

  // Only what's unusual, after the name: "herdr \u00b7 spike \u21912 \u21931". The repo or
  // branch goes when the name already says it (a worktree is named after its branch),
  // and master/main go: nearly every space is on one. When the row is full, it
  // and the name both start from their text's width and give way in proportion.
  gitTail(g, tree, name, t) {
    const raw = g.branch ?? "detached";
    const fullName = name.toLowerCase();
    const emoji = EMOJI.exec(name)?.[0];
    const label = emoji ? name.slice(emoji.length).trim().toLowerCase() : fullName;
    const same = (a) => {
      const text = a.toLowerCase();
      return text === fullName || text === label;
    };
    const branch = same(raw) || raw === "master" || raw === "main" ? "" : raw;
    const repo = tree || same(g.name) ? "" : g.name;
    const where = [repo, branch].filter(Boolean).join(" \u00b7 ");
    return h_flex()
      .flex_auto()
      .min_w(where ? SIDE_MIN : 0)
      .gap(5)
      .justify_end()
      .items_center()
      .text_size(11.5)
      .text_color(t.dim)
      .when(Boolean(where), (el) => el.child(div().min_w(0).truncate().child(where)))
      .when(g.ahead > 0, (el) => el.child(div().flex_none().text_color(t.ansi2).child(`\u2191${g.ahead}`)))
      .when(g.behind > 0, (el) => el.child(div().flex_none().text_color(t.ansi1).child(`\u2193${g.behind}`)));
  }

  // An agent's or tab's name, cut short to fit the row.
  name(text) {
    return div().flex_1().min_w(0).truncate().child(text);
  }

  // A row's right end, the same on every row so the slots line up: a fold
  // arrow (tabs with several terminals), the status (spinner while working,
  // a dot when blocked or done), then the × or + shown on the active or
  // hovered row.
  tail(status, arrow, action, t) {
    const mark = this.status(status, t);
    return h_flex().flex_none().gap(4).items_center()
      .when(Boolean(arrow), (el) => el.child(arrow))
      .child(h_flex().w(10).h(CHEVRON).flex_none().items_center().justify_center().when(Boolean(mark), (el) => el.child(mark)))
      .child(h_flex().w(12).h(CHEVRON).flex_none().items_center().justify_center().when(Boolean(action), (el) => el.child(action)));
  }

  // The program icon. Two programs or more (a folded tab with several
  // agents): their icons overlap.
  icon(progs, t) {
    const one = (prog, size) => (prog.tint ? svg(prog.icon).size(size).text_color(t.muted) : image(prog.icon).size(size));
    const shown = progs.filter((p) => p?.icon).slice(0, 2);
    return h_flex().relative().size(CHEVRON).flex_none().items_center().justify_center()
      .when(shown.length === 1, (el) => el.child(one(shown[0], 14)))
      .when(shown.length === 2, (el) => el
        .child(div().absolute().left(0).top(0).child(one(shown[0], 12)))
        .child(div().absolute().left(6).top(6).child(one(shown[1], 12))));
  }

  // The most urgent of several statuses: blocked, then working, then done.
  rollup(statuses) {
    for (const s of ["blocked", "working", "done"]) if (statuses.includes(s)) return s;
    return null;
  }

  tabStatus(c, ps, byPane) {
    return this.rollup([c.status, ...ps.filter((p) => p.tab === c.id).map((p) => byPane.get(p.pane)?.status)]);
  }

  arrow(id, open, color, toggle, t) {
    return div().id(id).size(CHEVRON).flex_none().flex().items_center().justify_center().rounded(3)
      .text_color(color).hover((s) => s.text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); toggle(); cx.notify(); })
      // Lucide draws the arrow in the middle half of its box: 16 shows about 8 px.
      .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(16));
  }

  toggleTab(id) {
    if (this.tabsOpened.has(id)) this.tabsOpened.delete(id);
    else this.tabsOpened.add(id);
    const ids = new Set(spaces().flatMap((s) => (s.tabs ?? []).map((c) => c.id)));
    localStorage.setItem("tabs.opened", JSON.stringify([...this.tabsOpened].filter((x) => ids.has(x))));
  }

  // An opened tab with several terminals lists each under it: an agent by its
  // title, or a plain terminal. A click focuses that pane.
  paneRows(w, c, list, indent, byPane, t) {
    return list.flatMap((p) => {
      const a = byPane.get(p.pane);
      const on = w.active && c.active && p.focused;
      const name = p.name || (a ? clean(a.title) || a.program?.name || "Agent" : p.program?.name ?? (p.title || "Terminal"));
      const prog = (a ?? p).program;
      const row = h_flex().id(`pane-${p.pane}`)
        .when(this.cursorOn(`pane-${p.pane}`), (el) => el.border_1().border_color(t.accent)).h(26).flex_none().pl(indent + CHEVRON + ICON_GAP).pr(ROW_PAD).gap(ICON_GAP).items_center().rounded(7)
        .text_size(12.5).text_color(on ? t.foreground : t.muted)
        .when(on, (el) => el.bg(t.hover))
        .hover((s) => s.bg(t.hover))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => {
          if (!w.active) run("space.select", { id: w.id });
          if (!c.active) run("tab.select", { id: c.id });
          run("pane.focus", { pane: p.pane });
          cx.notify();
        })
        .child(this.icon([prog], t))
        .child(this.name(name))
        .child(this.tail(a?.status, null, null, t));
      return [this.navAdd(`pane-${p.pane}`, { kind: "pane", w, c, p }, row)];
    });
  }

  tabsOpen(w) {
    return !this.tabsFolded.has(w.id);
  }

  toggleTabs(w) {
    if (this.tabsFolded.has(w.id)) this.tabsFolded.delete(w.id);
    else this.tabsFolded.add(w.id);
    const ids = new Set(spaces().map((s) => s.id));
    localStorage.setItem("tabs.folded", JSON.stringify([...this.tabsFolded].filter((id) => ids.has(id))));
  }

  chevron(w, t) {
    const open = this.tabsOpen(w);
    // One tab or none: little to fold, so the arrow steps back.
    const few = (w.tabs?.length ?? 0) <= 1;
    return this.arrow(`fold-${w.id}`, open, few ? t.dim : t.muted, () => this.toggleTabs(w), t);
  }

  // New tab, on the active or hovered space's row: drawn like a tab row's ×, at
  // the same right edge. Opens the menu the top bar's + used (it adds to the
  // active space, so another space is selected first).
  addTab(w, t) {
    return div().id(`add-${w.id}`).flex_none().text_color(t.dim).hover((s) => s.text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        if (!w.active) run("space.select", { id: w.id });
        openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 });
      })
      .child(svg("mods/workspace-chrome/plus.svg").size(12));
  }

  // Remember which row the pointer is on, so it can show its + or ×.
  hover(key) {
    return (on, cx) => {
      if (on) this.hovered = key;
      else if (this.hovered === key) this.hovered = null;
      cx.notify();
    };
  }

  // Working: spinner. Blocked or done: a dot in its color. Idle: nothing.
  status(status, t) {
    if (status === "working") return svg("mods/workspace-chrome/spinner.svg").size(10).flex_none().text_color(t.working).spin(900);
    if (status === "blocked" || status === "done") return div().size(5).rounded(3).flex_none().bg(t[status]);
    return null;
  }

  // A space's tabs: status, program icon, name, close on the shown one. A tab
  // with several terminals folds: folded (the default), it keeps its own name;
  // opened, it lists its terminals under it (paneRows).
  tabRows({ w, tree }, t, ps, byPane) {
    if (!this.tabsOpen(w)) return [];
    const indent = ROW_PAD + TREE_INDENT + (tree ? TREE_INDENT : 0);
    // Tabs move only within their space, so a drag shows feedback only there.
    const dragged = (w.tabs ?? []).find((x) => x.id === this.tabPressed);
    return (w.tabs ?? []).flatMap((c) => {
      const lead = ps.find((p) => p.tab === c.id && p.program?.agent) ?? ps.find((p) => p.tab === c.id);
      const program = lead?.program;
      const name = label(c, lead);
      const on = w.active && c.active;
      const target = dragged && this.tabOver === c.id && dragged.id !== c.id;
      const list = ps.filter((p) => p.tab === c.id && p.terminal);
      const several = list.length > 1;
      const opened = several && this.tabsOpened.has(c.id);
      const inside = list.map((p) => byPane.get(p.pane)).filter(Boolean);
      const many = several && !opened && inside.length > 1;
      const first = several ? this.arrow(`tab-fold-${c.id}`, opened, t.muted, () => this.toggleTab(c.id), t) : null;
      // An opened tab leaves its status to its terminals' rows.
      const status = opened ? null : this.tabStatus(c, ps, byPane);
      const closing = on || this.hovered === `tab-${c.id}`;
      const text = c.zoomed ? `${name} Z` : name;
      const row = h_flex().relative().id(`tab-${c.id}`)
        .when(this.cursorOn(`tab-${c.id}`), (el) => el.border_1().border_color(t.accent)).h(26).flex_none().pl(indent).pr(ROW_PAD).gap(ICON_GAP).items_center().rounded(7)
        .text_size(12.5).text_color(on ? t.foreground : t.muted)
        .when(on, (el) => el.bg(t.selected))
        .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
        .when(dragged?.id === c.id && this.tabOver !== c.id, (el) => el.opacity(0.5))
        .when(target, (el) => el.child(
          div().absolute().left(0).right(0).h(2).bg(t.accent)
            .when(dragged.index < c.index, (line) => line.bottom(0))
            .when(dragged.index > c.index, (line) => line.top(0)),
        ))
        .on_mouse_down("left", (e, cx) => {
          cx.stop_propagation();
          this.tabPressed = c.id;
          this.tabOver = c.id;
          if (e.click_count === 2) run("tab.rename", { id: c.id });
        })
        .on_mouse_move((_e, cx) => {
          const over = (w.tabs ?? []).some((x) => x.id === this.tabPressed) ? c.id : null;
          if (this.tabPressed !== null && this.tabOver !== over) {
            this.tabOver = over;
            cx.notify();
          }
        })
        .on_mouse_up("left", (_e, cx) => {
          const from = this.tabPressed;
          this.tabPressed = null;
          this.tabOver = null;
          if (from && from !== c.id && w.tabs.some((x) => x.id === from)) run("tab.move", { id: from, index: c.index });
          else if (from === c.id) {
            if (!w.active) run("space.select", { id: w.id });
            run("tab.select", { id: c.id });
          }
          cx.notify();
        })
        .on_hover(this.hover(`tab-${c.id}`))
        .on_mouse_down("right", (_e, cx) => {
          cx.stop_propagation();
          openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: w.id } } });
        })
        // A middle click closes it, like its ×.
        .on_mouse_down("middle", (_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); })
        .child(this.icon(many ? inside.map((x) => x.program) : [program?.icon || list.length ? program : FILE], t))
        .child(many
          ? h_flex().flex_1().min_w(0).gap(6).items_center()
            .child(div().min_w(0).truncate().child(text))
            .child(div().flex_none().text_size(11).text_color(t.dim).child(`${inside.length} agents`))
          : this.name(text))
        .child(this.tail(status, first, closing && div().id(`close-${c.id}`).flex_none().text_color(t.dim).hover((s) => s.text_color(t.foreground))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); })
          .child(svg("mods/pane/close.svg").size(12)), t));
      this.navAdd(`tab-${c.id}`, { kind: "tab", w, c, several }, row);
      if (opened) return [row, ...this.paneRows(w, c, list, indent, byPane, t)];
      return [row];
    });
  }

  row({ w, i, g, tree }, t, ps, byPane) {
    const open = this.tabsOpen(w);
    // With its tabs listed, the shown tab carries the highlight instead of the space.
    const on = w.active && !(open && w.tabs?.length);
    // An open space leaves its status to its tabs' rows.
    const status = open ? null : this.rollup([w.status, ...(w.tabs ?? []).map((c) => this.tabStatus(c, ps, byPane))]);
    const fromIndex = this.pressed === null ? -1 : spaces().findIndex(s => s.id === this.pressed);
    const colors = shared("space.colors") ?? {};
    const color = colors[w.id] ?? "ansi6";
    const fill = color.startsWith("#") ? color : (MARK[color] ?? t[color]);
    return this.navAdd(`space-${w.id}`, { kind: "space", w }, v_flex()
      .relative()
      .id(`space-${w.id}`)
      .when(this.cursorOn(`space-${w.id}`), (el) => el.border_1().border_color(t.accent))
      .pr(ROW_PAD)
      .h(rowHeight({ tree }))
      .flex_none()
      .justify_center()
      .rounded(8)
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .when(this.pressed === w.id && this.over !== w.id, (el) => el.opacity(0.5))
      .when(this.pressed !== null && this.over === w.id && this.pressed !== w.id, (el) => el.child(
        div().absolute().left(0).right(0).h(2).bg(t.accent)
          .when(fromIndex < i, line => line.bottom(0))
          .when(fromIndex > i, line => line.top(0)),
      ))
      .on_mouse_down("left", (e, cx) => {
        this.pressed = w.id;
        this.over = w.id;
        if (e.click_count === 2) { this.toggleTabs(w); cx.notify(); }
      })
      .on_mouse_move((_e, cx) => {
        const source = spaces().find(s => s.id === this.pressed);
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? w.id : null;
        if (this.pressed !== null && this.over !== over) {
          this.over = over;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressed;
        const over = this.over;
        this.pressed = null;
        this.over = null;
        if (from !== null && over === w.id && from !== w.id) {
          const index = spaces().findIndex(s => s.id === w.id);
          if (index !== -1) run("space.move", { id: from, index: index + 1 });
        } else if (from === w.id) run("space.select", { id: w.id });
        cx.notify();
      })
      .on_hover(this.hover(`space-${w.id}`))
      .on_mouse_down("right", () => this.menu(w))
      .child(h_flex().w_full().min_w(0).pl(ROW_PAD).items_center().child(
        h_flex()
          .flex_1()
          .min_w(0)
          .gap(9)
          .items_center()
          .child(h_flex().flex_none().gap(LEAD_GAP).items_center()
            .when(Boolean(tree), el => el.pl(TREE_INDENT))
            .child(this.chevron(w, t))
            .when(Boolean(tree), el => el.child(svg("mods/workspace-chrome/branch.svg").size(13).flex_none().text_color(t.dim)))
            .when(!tree, el => el.child(h_flex().size(18).flex_none().rounded(5).bg(fill).items_center().justify_center().text_size(10.5).font_bold().text_color("#ffffff").child(spaceAvatar(w.name)))))
          .child(div().flex_initial().min_w(SIDE_MIN).truncate().text_color(t.foreground).child(w.name))
          .child(g ? this.gitTail(g, tree, w.name, t) : div().flex_1())
          .child(this.tail(status, null, (w.active || this.hovered === `space-${w.id}`) && this.addTab(w, t), t)),
      )));
  }

  compact({ w, i }, t) {
    // The cursor records the rail cell itself: it is the list's child, the one the list scrolls to.
    return this.navAdd(`space-${w.id}`, { kind: "space", w }, railCell(h_flex()
      .id(`space-${w.id}`)
      .when(this.cursorOn(`space-${w.id}`), (el) => el.border_1().border_color(t.accent))
      .relative()
      .w(RAIL_CELL)
      .h(26)
      .rounded(6)
      .justify_center()
      .items_center()
      .when(w.active, (el) => el.bg(t.selected))
      .when(!w.active, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click(() => run("space.select", { id: w.id }))
      .child(div().text_color(w.active ? t.foreground : t.muted).child(String(i + 1)))
      .child(div().absolute().right(5).text_color(tone(t, w.status)).child(glyph(w.status)))));
  }

  render() {
    const t = theme();
    const collapsed = narrow();
    const palette = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
    const sp = spaces();
    const ids = new Set(sp.map(p => p.id));
    const kept = Object.fromEntries(Object.entries(shared("space.colors") ?? {}).filter(([id]) => ids.has(id)));
    let changed = Object.keys(kept).length !== Object.keys(shared("space.colors") ?? {}).length;
    for (const p of sp) {
      if (kept[p.id] || p.name === "~") continue;
      const uses = c => Object.values(kept).filter(v => v === c).length;
      kept[p.id] = palette.reduce((best, c) => uses(c) < uses(best) ? c : best);
      changed = true;
    }
    if (changed) setShared("space.colors", kept);
    this.focused = this.handle.is_focused();
    this.navRows = [];
    const rows = this.grouped(t, collapsed);
    this.nav = this.navRows.map((n) => ({ ...n, index: rows.indexOf(n.el) }));
    // A cursor whose row went (closed, folded away) lands on the nearest one.
    if (this.focused && !this.nav.some((n) => n.key === this.cursor)) this.cursor = this.nav[0]?.key ?? null;
    // Bring the shown row into view when it, or its place in the list, changes; a row already in view stays put.
    const shownSpace = sp.find((p) => p.active), shownTab = shownSpace?.tabs?.find((c) => c.active);
    const at = (key) => this.nav.find((n) => n.key === key)?.index ?? -1;
    const tabAt = shownTab ? at(`tab-${shownTab.id}`) : -1;
    this.activeAt = tabAt >= 0 ? tabAt : shownSpace ? at(`space-${shownSpace.id}`) : -1;
    const shownKey = `${shownSpace?.id}/${shownTab?.id}`;
    if (shownKey !== this.revealed || this.activeAt !== this.revealedAt) {
      this.revealed = shownKey;
      this.revealedAt = this.activeAt;
      if (this.activeAt >= 0) this.scroll.scroll_to_item(this.activeAt);
    }
    return v_flex().id("nerd-tree").size_full().min_h(0).bg(t.chrome).text_size(13)
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .child(h_flex().h(31).pl(16).pr(10).items_center().justify_between().text_size(11.5).text_color(t.dim)
        .when(collapsed, el => el.pl(0).pr(0).justify_center())
        .when(!collapsed, el => el.child(div().flex_1().child("Spaces")))
        .when(!collapsed && this.focused, el => el.child(div().flex_none().mr(6).text_size(10.5).child("vim: j k h l ⏎ esc")))
        .child(div().id("space-new").size(26).flex_none().flex().items_center().justify_center().rounded(6).hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => run("space.new")).child(svg("mods/workspace-chrome/plus.svg").size(14))))
      .child(v_flex().id("space-list").flex_1().min_h(0).px(collapsed ? 0 : 8).pb(14).overflow_y_scrollbar().mode("always").track_scroll(this.scroll)
        // A block above (another mod's) growing, or the window resizing, shrinks this list and can push the shown row out.
        .on_size_change((_size, cx) => { if (this.activeAt >= 0) { this.scroll.scroll_to_item(this.activeAt); cx.notify(); } })
        .on_mouse_up("left", (_e, cx) => { this.pressed = null; this.tabPressed = null; this.tabOver = null; cx.notify(); })
        .children(rows));
  }
}
