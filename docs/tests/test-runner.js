const suite = [];

export function test(name, fn) {
  suite.push({ name, fn });
}

export function assertTrue(condition, message = 'Expected condition to be truthy') {
  if (!condition) throw new Error(message);
}

export function assertEqual(actual, expected, message = '') {
  if (actual !== expected) {
    const prefix = message ? `${message}: ` : '';
    throw new Error(`${prefix}expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

export function assertApprox(actual, expected, tolerance, message = '') {
  if (Math.abs(actual - expected) > tolerance) {
    const prefix = message ? `${message}: ` : '';
    throw new Error(`${prefix}expected ${expected} (±${tolerance}), got ${actual}`);
  }
}

export async function assertThrows(fn, message = 'Expected function to throw') {
  let threw = false;
  try {
    await fn();
  } catch {
    threw = true;
  }
  if (!threw) throw new Error(message);
}

function createRow(status, name, detail = '') {
  const li = document.createElement('li');
  li.className = `test-row ${status}`;
  li.innerHTML = `<span class="badge">${status.toUpperCase()}</span> <span class="name"></span>`;
  li.querySelector('.name').textContent = name;
  if (detail) {
    const pre = document.createElement('pre');
    pre.className = 'detail';
    pre.textContent = detail;
    li.appendChild(pre);
  }
  return li;
}

export async function runTests(container) {
  container.innerHTML = '';
  const summary = document.createElement('div');
  summary.className = 'test-summary';
  summary.textContent = 'Running tests...';
  const list = document.createElement('ul');
  list.className = 'test-list';
  container.append(summary, list);

  let passed = 0;
  let failed = 0;

  for (const item of suite) {
    const started = performance.now();
    try {
      await item.fn();
      const ms = (performance.now() - started).toFixed(1);
      passed += 1;
      list.appendChild(createRow('pass', `${item.name} (${ms} ms)`));
    } catch (err) {
      failed += 1;
      list.appendChild(createRow('fail', item.name, err?.stack || String(err)));
    }
  }

  const total = passed + failed;
  summary.textContent = `${passed}/${total} passed, ${failed} failed`;
  summary.dataset.status = failed === 0 ? 'pass' : 'fail';
  return { passed, failed, total };
}
