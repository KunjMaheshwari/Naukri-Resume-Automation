"use strict";

const cron = require("node-cron");
const {
  RUN_RESULT,
  NON_RETRYABLE_AUTH_STATUSES,
  RECOVERABLE_ERROR_CATEGORIES,
} = require("./constants");
const { Logger } = require("./logger");
const { ExecutionHistory } = require("./history");
const { NotificationService } = require("./notifier");
const { runAutomation } = require("./runner");
const { delay } = require("./browser");

function isRetryableResult(summary) {
  if (!summary) return false;
  if (
    summary.result === RUN_RESULT.SUCCESS ||
    summary.result === RUN_RESULT.SKIPPED_LOCKED ||
    summary.result === RUN_RESULT.NEEDS_MANUAL_AUTH
  ) {
    return false;
  }

  if (NON_RETRYABLE_AUTH_STATUSES.has(summary.authStatus)) {
    return false;
  }

  return RECOVERABLE_ERROR_CATEGORIES.has(summary.errorCategory);
}

class AutomationScheduler {
  constructor(config, options = {}) {
    this.config = config;
    this.runFn = options.runAutomation || runAutomation;
    this.cronModule = options.cron || cron;
    this.delayFn = options.delay || delay;
    this.logger =
      options.logger ||
      new Logger({
        executionId: "scheduler",
        logsDir: config.paths.logsDir,
        level: config.logging.level,
        secrets: [config.credentials.password, config.notifications?.telegramBotToken],
        silentConsole: Boolean(options.silentConsole),
      });
    this.history = options.history || new ExecutionHistory(config.paths.historyFile);
    this.notifier =
      options.notifier || new NotificationService(config, { logger: this.logger });

    this.tasks = [];
    this.running = false;
    this.activeExecutionPromise = null;
  }

  getScheduleSummary() {
    return {
      timezone: this.config.scheduler.timezone,
      times: this.config.scheduler.times.map((t) => ({
        time: t.raw,
        cron: t.cron,
      })),
      maxRetries: this.config.scheduler.maxRetries,
      retryDelaySec: this.config.scheduler.retryDelaySec,
    };
  }

  async executeWithRetry(trigger = "scheduled") {
    if (this.activeExecutionPromise) {
      this.logger.warn("Scheduled trigger skipped because a previous run is still active", {
        trigger,
      });
      return {
        result: RUN_RESULT.SKIPPED_LOCKED,
        reason: "Scheduler already has an active execution in progress.",
      };
    }

    const executeLoop = async () => {
      const maxAttempts = 1 + Math.max(0, this.config.scheduler.maxRetries);
      let lastSummary = null;

      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        this.logger.info("Starting scheduled automation attempt", {
          trigger,
          attempt,
          maxAttempts,
        });

        lastSummary = await this.runFn(this.config, {
          trigger: attempt === 1 ? trigger : `${trigger}_retry_${attempt - 1}`,
          notify: false,
        });

        if (lastSummary.result === RUN_RESULT.SUCCESS) {
          this.logger.info("Scheduled automation succeeded", {
            executionId: lastSummary.executionId,
            attempt,
          });
          await this.notifier.notifyExecution(lastSummary, this.history.getMonitoringStats());
          return lastSummary;
        }

        if (!isRetryableResult(lastSummary)) {
          this.logger.warn("Failure is not retryable; stopping retry loop", {
            executionId: lastSummary.executionId,
            result: lastSummary.result,
            authStatus: lastSummary.authStatus,
            errorCategory: lastSummary.errorCategory,
          });
          await this.notifier.notifyExecution(lastSummary, this.history.getMonitoringStats());
          return lastSummary;
        }

        if (attempt < maxAttempts) {
          const waitMs = this.config.scheduler.retryDelaySec * 1000;
          this.logger.warn("Recoverable failure detected; scheduling retry", {
            executionId: lastSummary.executionId,
            attempt,
            nextAttempt: attempt + 1,
            retryDelaySec: this.config.scheduler.retryDelaySec,
            errorCategory: lastSummary.errorCategory,
          });
          await this.delayFn(waitMs);
        }
      }

      if (lastSummary) {
        await this.notifier.notifyExecution(lastSummary, this.history.getMonitoringStats());
      }
      return lastSummary;
    };

    this.activeExecutionPromise = executeLoop();
    try {
      return await this.activeExecutionPromise;
    } finally {
      this.activeExecutionPromise = null;
    }
  }

  start() {
    if (this.running) {
      return this.tasks;
    }

    const { timezone, times } = this.config.scheduler;
    this.tasks = times.map((slot) => {
      const task = this.cronModule.schedule(
        slot.cron,
        () => {
          this.executeWithRetry(`scheduled_${slot.raw}`).catch(async (err) => {
            this.logger.error("Unhandled error in scheduled task", {
              slot: slot.raw,
              error: err.message,
            });
            await this.notifier.notifySchedulerFailure(
              err,
              { slot: slot.raw },
              this.history.getMonitoringStats(),
            );
          });
        },
        {
          scheduled: true,
          timezone,
        },
      );
      return { slot, task };
    });

    this.running = true;
    this.logger.info("Automation scheduler started", this.getScheduleSummary());
    return this.tasks;
  }

  stop() {
    for (const item of this.tasks) {
      try {
        item.task.stop();
      } catch {
        // ignore stop errors
      }
    }
    this.tasks = [];
    this.running = false;
    this.logger.info("Automation scheduler stopped");
  }
}

module.exports = {
  AutomationScheduler,
  isRetryableResult,
};
