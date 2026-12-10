const MAX_AUDIT_ENTRIES = 50;

/**
 * Manages autonomous scheduled and on-demand critical tasks with
 * overlap protection, accurate nextRunAt tracking, and deduplicated error auditing.
 */
export class TaskManager {
  constructor({ store = null } = {}) {
    this.store = store;
    /** @type {Map<string, object>} */
    this.tasks = new Map();
    /** @type {Array<object>} */
    this.auditLog = [];
  }

  /**
   * Registers an autonomous task.
   * @param {object} def
   * @param {string} def.name
   * @param {string} def.description
   * @param {number} def.intervalMs
   * @param {() => Promise<{ status: 'ok' | 'alert', summary: string }>} def.run
   * @param {boolean} [def.enabled=true]
   */
  register({ name, description, intervalMs, run, enabled = true }) {
    if (this.tasks.has(name)) {
      throw new Error(`Task "${name}" is already registered.`);
    }

    const savedTasks = this.store?.get('tasks', {});
    const savedPaused = savedTasks?.paused?.[name];
    const paused = typeof savedPaused === 'boolean' ? savedPaused : !enabled;

    this.tasks.set(name, {
      name,
      description,
      intervalMs,
      run,
      paused,
      isRunning: false,
      timer: null,
      lastRunAt: null,
      nextRunAt: null,
      lastStatus: 'never',
      lastSummary: 'Not yet executed',
      lastLoggedError: null,
      runCount: 0,
    });
  }

  startAll() {
    for (const task of this.tasks.values()) {
      if (!task.paused) {
        this.#schedule(task);
      }
    }
  }

  stopAll() {
    for (const task of this.tasks.values()) {
      if (task.timer) {
        clearInterval(task.timer);
        task.timer = null;
      }
      task.nextRunAt = null;
    }
  }

  /**
   * Executes a task immediately by name. Prevents overlapping runs.
   * @param {string} name
   * @param {string} [actor='scheduler']
   */
  async runNow(name, actor = 'scheduler') {
    const task = this.#requireTask(name);
    if (task.isRunning) {
      return { status: 'skipped', summary: 'Task is already running' };
    }

    task.isRunning = true;
    task.lastRunAt = new Date();
    task.runCount += 1;

    try {
      const result = await task.run();
      task.lastStatus = result.status;
      task.lastSummary = result.summary;
      task.lastLoggedError = null;

      if (actor !== 'scheduler') {
        this.recordAudit(actor, `run:${name}`, `${result.status} — ${result.summary}`);
      }
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      task.lastStatus = 'error';
      task.lastSummary = message;

      // Log each distinct error only once until the task succeeds again
      if (task.lastLoggedError !== message) {
        task.lastLoggedError = message;
        this.recordAudit(actor, `error:${name}`, message);
      }
      return { status: 'error', summary: message };
    } finally {
      task.isRunning = false;
      if (!task.paused && task.timer) {
        task.nextRunAt = new Date(Date.now() + task.intervalMs);
      }
    }
  }

  pause(name, actor = 'admin') {
    const task = this.#requireTask(name);
    task.paused = true;
    task.nextRunAt = null;
    if (task.timer) {
      clearInterval(task.timer);
      task.timer = null;
    }
    this.#persistTaskStates();
    this.recordAudit(actor, `pause:${name}`, 'Task paused');
  }

  resume(name, actor = 'admin') {
    const task = this.#requireTask(name);
    task.paused = false;
    this.#schedule(task);
    this.#persistTaskStates();
    this.recordAudit(actor, `resume:${name}`, 'Task resumed');
  }

  restart(name, actor = 'admin') {
    const task = this.#requireTask(name);
    if (task.timer) {
      clearInterval(task.timer);
      task.timer = null;
    }
    task.paused = false;
    this.#schedule(task);
    this.#persistTaskStates();
    this.recordAudit(actor, `restart:${name}`, 'Task restarted');
  }

  getTask(name) {
    const t = this.tasks.get(name);
    if (!t) return null;
    return this.#snapshot(t);
  }

  list() {
    return Array.from(this.tasks.values()).map((t) => this.#snapshot(t));
  }

  recordAudit(actor, action, detail) {
    this.auditLog.unshift({
      timestamp: new Date().toISOString(),
      actor,
      action,
      detail,
    });
    if (this.auditLog.length > MAX_AUDIT_ENTRIES) {
      this.auditLog.length = MAX_AUDIT_ENTRIES;
    }
  }

  getAuditLog(limit = 10) {
    return this.auditLog.slice(0, limit);
  }

  #persistTaskStates() {
    if (!this.store) return;
    const paused = {};
    for (const [name, t] of this.tasks.entries()) {
      paused[name] = t.paused;
    }
    this.store.set('tasks', { paused });
  }

  #snapshot(t) {
    return {
      name: t.name,
      description: t.description,
      intervalSec: Math.round(t.intervalMs / 1000),
      paused: t.paused,
      isRunning: t.isRunning,
      lastRunAt: t.lastRunAt,
      nextRunAt: t.nextRunAt,
      lastStatus: t.lastStatus,
      lastSummary: t.lastSummary,
      runCount: t.runCount,
    };
  }

  #requireTask(name) {
    const task = this.tasks.get(name);
    if (!task) {
      throw new Error(`Unknown task: "${name}"`);
    }
    return task;
  }

  #schedule(task) {
    if (task.timer) return;
    task.nextRunAt = new Date(Date.now() + task.intervalMs);
    task.timer = setInterval(() => {
      void this.runNow(task.name, 'scheduler');
    }, task.intervalMs);
    task.timer.unref?.();
  }
}
