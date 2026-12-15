const test = require('node:test');
const assert = require('node:assert/strict');

process.env.FIREBASE_PROJECT_ID = 'demo-smartair';
process.env.FIREBASE_SERVICE_ACCOUNT_PATH = '';
process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9199';
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8788';

const {
  ACTIVE_WORKER_POLL_INTERVAL_MS,
  DEFAULT_WORKER_BATCH_SIZE,
  DEFAULT_WORKER_CONCURRENCY,
  DEFAULT_WORKER_POLL_INTERVAL_MS,
  createAlertEvaluationJob,
  getWorkerBatchSize,
  getWorkerConcurrency,
  getWorkerPollIntervalMs,
  getQueueSnapshot,
  isAlertWorkerEnabled,
  runWithConcurrency,
  safeErrorDetails,
  startAlertEvaluationWorker
} = require('../services/alertEngine');

function createScheduler() {
  const tasks = [];
  return {
    schedule(callback, delayMs) {
      const task = { callback, delayMs, cancelled: false };
      tasks.push(task);
      return task;
    },
    cancel(task) {
      task.cancelled = true;
    },
    pending() {
      return tasks.filter(task => !task.cancelled);
    },
    async runNext() {
      const task = tasks.find(candidate => !candidate.cancelled);
      assert.ok(task, 'expected a scheduled worker run');
      task.cancelled = true;
      await task.callback();
    }
  };
}

test('worker poll interval defaults to 60 seconds and accepts a valid environment value', () => {
  assert.equal(DEFAULT_WORKER_POLL_INTERVAL_MS, 60_000);
  assert.equal(getWorkerPollIntervalMs(undefined), 60_000);
  assert.equal(getWorkerPollIntervalMs('15000'), 15_000);
  assert.throws(() => getWorkerPollIntervalMs('0'), /must be an integer/);
});

test('alert worker setting defaults to enabled and validates explicit values', () => {
  assert.equal(isAlertWorkerEnabled(undefined), true);
  assert.equal(isAlertWorkerEnabled(''), true);
  assert.equal(isAlertWorkerEnabled('true'), true);
  assert.equal(isAlertWorkerEnabled(' FALSE '), false);
  assert.throws(() => isAlertWorkerEnabled('disabled'), /must be true or false/);
});

test('disabled worker does not enqueue alert evaluation jobs', () => {
  const previousSetting = process.env.ALERT_WORKER_ENABLED;
  process.env.ALERT_WORKER_ENABLED = 'false';
  try {
    let createCalls = 0;
    const transaction = {
      create() {
        createCalls += 1;
      }
    };
    const ref = createAlertEvaluationJob(transaction, {
      kind: 'reading',
      userId: 'test-user',
      moduleId: 'test-module',
      readingId: 'test-reading'
    });
    assert.equal(ref, null);
    assert.equal(createCalls, 0);
  } finally {
    if (previousSetting === undefined) delete process.env.ALERT_WORKER_ENABLED;
    else process.env.ALERT_WORKER_ENABLED = previousSetting;
  }
});

test('disabled worker does not process jobs or schedule polls', async () => {
  const scheduler = createScheduler();
  let runs = 0;
  const previousSetting = process.env.ALERT_WORKER_ENABLED;
  const originalInfo = console.info;
  process.env.ALERT_WORKER_ENABLED = 'false';
  console.info = () => {};
  const stop = startAlertEvaluationWorker({
    processJobs: async () => { runs += 1; },
    scheduleTimeout: scheduler.schedule.bind(scheduler),
    cancelTimeout: scheduler.cancel.bind(scheduler)
  });

  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(runs, 0);
    assert.deepEqual(scheduler.pending(), []);
    stop();
  } finally {
    if (previousSetting === undefined) delete process.env.ALERT_WORKER_ENABLED;
    else process.env.ALERT_WORKER_ENABLED = previousSetting;
    console.info = originalInfo;
  }
});

test('worker batch size and concurrency have bounded defaults and reject invalid values', () => {
  assert.equal(DEFAULT_WORKER_BATCH_SIZE, 50);
  assert.equal(DEFAULT_WORKER_CONCURRENCY, 5);
  assert.equal(getWorkerBatchSize(undefined), 50);
  assert.equal(getWorkerBatchSize('75'), 75);
  assert.throws(() => getWorkerBatchSize('101'), /must be an integer/);
  assert.equal(getWorkerConcurrency(undefined), 5);
  assert.equal(getWorkerConcurrency('3'), 3);
  assert.throws(() => getWorkerConcurrency('0'), /must be an integer/);
});

test('top-level failures back off exponentially, cap delay, and resume idle polling after success', async t => {
  const scheduler = createScheduler();
  let runs = 0;
  const stop = startAlertEvaluationWorker({
    intervalMs: 60_000,
    backoffBaseMs: 10,
    maxBackoffMs: 25,
    processJobs: async () => {
      runs += 1;
      if (runs <= 3) throw new Error('temporary Firestore outage');
    },
    scheduleTimeout: scheduler.schedule.bind(scheduler),
    cancelTimeout: scheduler.cancel.bind(scheduler),
    onError: () => {}
  });
  t.after(stop);

  await new Promise(resolve => setImmediate(resolve));
  assert.equal(scheduler.pending()[0].delayMs, 10);
  await scheduler.runNext();
  assert.equal(scheduler.pending()[0].delayMs, 20);
  await scheduler.runNext();
  assert.equal(scheduler.pending()[0].delayMs, 25);
  await scheduler.runNext();
  assert.equal(runs, 4);
  assert.equal(scheduler.pending()[0].delayMs, 60_000);
});

test('worker logs safe Firestore error code and HTTP status without error messages', async t => {
  const scheduler = createScheduler();
  const logEntries = [];
  const originalError = console.error;
  console.error = (...args) => logEntries.push(args);
  const stop = startAlertEvaluationWorker({
    intervalMs: 60_000,
    processJobs: async () => {
      const error = new Error('sensitive document contents must not be logged');
      error.code = 'resource-exhausted';
      error.statusCode = 429;
      throw error;
    },
    scheduleTimeout: scheduler.schedule.bind(scheduler),
    cancelTimeout: scheduler.cancel.bind(scheduler)
  });

  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(logEntries, [[
      '[alerts] evaluation worker failed',
      {
        code: 'resource-exhausted',
        diagnostic: 'Firestore reported resource exhaustion or a quota limit.',
        status: 429
      }
    ]]);
    assert.equal(JSON.stringify(logEntries).includes('sensitive document contents'), false);
  } finally {
    stop();
    console.error = originalError;
  }
});

test('code 9 queue queries use a status-only fallback instead of exposing the original query error', async () => {
  const fallbackSnapshot = {
    docs: [{ id: 'fallback-job' }],
    size: 1
  };
  const query = {
    get: async () => {
      const error = new Error('private index details');
      error.code = 9;
      throw error;
    }
  };
  const snapshot = await getQueueSnapshot(
    'pending_queue_query',
    query,
    async () => fallbackSnapshot
  );
  assert.equal(snapshot.size, 1);
  assert.equal(snapshot.docs[0].id, 'fallback-job');
});

test('worker retains gRPC numeric codes and suppresses arbitrary code strings', () => {
  assert.deepEqual(safeErrorDetails({
    code: 9,
    status: 503,
    message: '9 FAILED_PRECONDITION: The query requires an index. document value must not be logged.'
  }, 'worker_failed'), {
    code: 9,
    diagnostic: 'Firestore reported an index-related precondition; verify the query and configured index.',
    status: 503
  });
  assert.deepEqual(safeErrorDetails({
    code: 9,
    workerOperation: 'expired_lease_query',
    message: 'private document contents are deliberately omitted'
  }, 'worker_failed'), {
    code: 9,
    diagnostic: 'Firestore returned FAILED_PRECONDITION; the sanitized log cannot determine the underlying cause.',
    operation: 'expired_lease_query'
  });
  assert.deepEqual(safeErrorDetails({
    code: 'unavailable',
    status: 'UNAVAILABLE',
    response: { status: 503 }
  }, 'worker_failed'), {
    code: 'unavailable',
    diagnostic: 'Firestore is unavailable; verify service connectivity.',
    status: 503
  });
  assert.deepEqual(
    safeErrorDetails({
      code: 'sensitive-device-secret-value',
      message: 'password=credential document contents'
    }, 'worker_failed'),
    {
      code: 'worker_failed',
      diagnostic: 'Worker operation failed; original error message suppressed for safety.'
    }
  );
});

test('bounded job execution never exceeds configured concurrency and waits for all jobs after a failure', async () => {
  let active = 0;
  let maximumActive = 0;
  const completed = [];
  await assert.rejects(runWithConcurrency([0, 1, 2, 3, 4], 2, async value => {
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    await new Promise(resolve => setImmediate(resolve));
    active -= 1;
    completed.push(value);
    if (value === 1) throw new Error('test failure');
  }), /test failure/);

  assert.equal(maximumActive, 2);
  assert.deepEqual(completed.sort(), [0, 1, 2, 3, 4]);
});

test('worker does not schedule another execution until the current execution finishes', async t => {
  const scheduler = createScheduler();
  let activeRuns = 0;
  let maximumActiveRuns = 0;
  let runCount = 0;
  let finishRun;
  const stop = startAlertEvaluationWorker({
    intervalMs: 10,
    processJobs: () => {
      runCount += 1;
      activeRuns += 1;
      maximumActiveRuns = Math.max(maximumActiveRuns, activeRuns);
      return new Promise(resolve => {
        finishRun = () => {
          activeRuns -= 1;
          resolve();
        };
      });
    },
    scheduleTimeout: scheduler.schedule.bind(scheduler),
    cancelTimeout: scheduler.cancel.bind(scheduler),
    onError: () => {}
  });
  t.after(stop);

  assert.equal(runCount, 1);
  assert.deepEqual(scheduler.pending(), []);
  finishRun();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(scheduler.pending()[0].delayMs, 10);

  const nextRun = scheduler.runNext();
  assert.equal(runCount, 2);
  assert.equal(maximumActiveRuns, 1);
  finishRun();
  await nextRun;
  assert.equal(maximumActiveRuns, 1);
});

test('worker polls quickly while a queue batch reports remaining backlog', async t => {
  const scheduler = createScheduler();
  let runs = 0;
  const stop = startAlertEvaluationWorker({
    intervalMs: 60_000,
    processJobs: async () => {
      runs += 1;
      return { hasMore: runs === 1 };
    },
    scheduleTimeout: scheduler.schedule.bind(scheduler),
    cancelTimeout: scheduler.cancel.bind(scheduler),
    onError: () => {}
  });
  t.after(stop);

  await new Promise(resolve => setImmediate(resolve));
  assert.equal(scheduler.pending()[0].delayMs, ACTIVE_WORKER_POLL_INTERVAL_MS);
  await scheduler.runNext();
  assert.equal(runs, 2);
  assert.equal(scheduler.pending()[0].delayMs, 60_000);
});
