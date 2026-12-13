import { expect, mock, test } from 'bun:test';
import { readFileSync } from 'node:fs';

function office({ checked = false, formula = '', code = 200, config = {}, busy = false, tabName = 'Actualización web' } = {}) {
  const calls = [];
  const schedules = [];
  const status = mock((message) => calls.push(message));
  const box = {
    getFormula: () => formula,
    isChecked: () => checked,
    getValue: () => checked,
    setValue(value) { checked = value; calls.push(value); },
  };
  const tab = {
    getName: () => tabName,
    getRange: (cell) => ({ A2: box, B2: { setValue: status } })[cell],
  };
  const fetch = mock(() => {
    calls.push('post');
    if (!code) throw new Error('private response');
    return { getResponseCode: () => code };
  });
  const services = {
    PropertiesService: {
      getScriptProperties: () => ({
        getProperties: () => ({
          AP_SHEET_ID: 'book', AP_CONTROL_GID: '42', AP_DISPATCH_TOKEN: 'test-only', ...config,
        }),
      }),
    },
    SpreadsheetApp: {
      openById: (id) => id === 'book' && { getSheetById: (gid) => gid === 42 && tab },
      flush: () => calls.push('flush'),
    },
    LockService: {
      getScriptLock: () => ({
        waitLock() { if (busy) throw new Error('busy'); },
        releaseLock() { calls.push('unlock'); },
      }),
    },
    Utilities: { formatDate: (_date, zone, format) => zone === 'Europe/Madrid' && format === 'dd/MM/yyyy HH:mm' && '13/12/2026 21:30' },
    UrlFetchApp: { fetch },
    ScriptApp: {
      getProjectTriggers: () => schedules.map(({ name }) => ({ getHandlerFunction: () => name })),
      newTrigger(name) {
        const plan = { name };
        return {
          timeBased() { return this; },
          everyMinutes(n) { plan.minutes = n; return this; },
          atHour(n) { plan.hour = n; return this; },
          everyDays(n) { plan.days = n; return this; },
          inTimezone(zone) { plan.zone = zone; return this; },
          create() { schedules.push(plan); },
        };
      },
    },
  };
  const source = readFileSync(new URL('./Office.gs', import.meta.url), 'utf8');
  // Execute the exact file copied to Apps Script, injecting only fake services.
  const load = new Function(...Object.keys(services), source +
    '\nreturn { installOfficeTriggers, pollOfficeRequest, nightlyOfficeUpdate };');
  return { ...load(...Object.values(services)), calls, schedules, fetch, status };
}

test('installation checks the empty control and cannot stack schedules or dispatch', () => {
  const app = office();
  app.installOfficeTriggers();
  expect(() => app.installOfficeTriggers()).toThrow();
  expect(app.schedules).toEqual([
    { name: 'pollOfficeRequest', minutes: 5 },
    { name: 'nightlyOfficeUpdate', hour: 3, days: 1, zone: 'Europe/Madrid' },
  ]);
  expect(app.fetch).not.toHaveBeenCalled();
  const pending = office({ checked: true });
  expect(() => pending.installOfficeTriggers()).toThrow();
  expect(pending.schedules).toEqual([]);
});

test('idle ticks do not write or dispatch; manual and nightly use the same fixed request', () => {
  const app = office();
  app.pollOfficeRequest();
  expect(app.status).not.toHaveBeenCalled();
  expect(app.fetch).not.toHaveBeenCalled();
  app.nightlyOfficeUpdate();
  const manual = office({ checked: true });
  manual.pollOfficeRequest();
  manual.pollOfficeRequest();
  expect(manual.fetch.mock.calls).toEqual(app.fetch.mock.calls);
  expect(manual.fetch).toHaveBeenCalledTimes(1);
  const [[url, options]] = manual.fetch.mock.calls;
  expect(url).toBe('https://api.github.com/repos/diego-alfadev/alfaro-partners-web/actions/workflows/deploy-ionos.yml/dispatches');
  expect(options).toMatchObject({
    method: 'post', contentType: 'application/json', followRedirects: false, muteHttpExceptions: true,
    headers: { Authorization: 'Bearer test-only', 'X-GitHub-Api-Version': '2026-03-10' },
  });
  expect(JSON.parse(options.payload)).toEqual({ ref: 'main', inputs: { deploy: 'true', operation: 'standard' } });
  expect(manual.status).toHaveBeenLastCalledWith(expect.stringMatching(/^13\/12\/2026 21:30 · Solicitud enviada/));
  expect(manual.calls.indexOf(false)).toBeGreaterThanOrEqual(0);
  expect(manual.calls.indexOf(false)).toBeLessThan(manual.calls.indexOf('flush'));
  expect(manual.calls.indexOf('flush')).toBeLessThan(manual.calls.indexOf('post'));
});

test('missing owner settings, invalid controls or no lock fail before sending', () => {
  for (const opts of [
    { config: { AP_DISPATCH_TOKEN: ' ' } }, { config: { AP_CONTROL_GID: '' } },
    { config: { AP_SHEET_ID: '' } }, { config: { AP_CONTROL_GID: '41' } },
    { formula: '=TRUE()' }, { checked: null }, { checked: 'TRUE' }, { busy: true }, { tabName: 'Inventario' },
  ]) {
    const app = office({ checked: true, ...opts });
    expect(() => app.nightlyOfficeUpdate()).toThrow();
    expect(app.fetch).not.toHaveBeenCalled();
    expect(app.status).not.toHaveBeenCalled();
  }
});

test('uncertain, rejected and redirected requests leave no retry or private error', () => {
  for (const code of [0, 302, 403, 503]) {
    const app = office({ checked: true, code });
    expect(() => app.pollOfficeRequest()).toThrow(/^Envío sin confirmar\.$/);
    expect(app.calls.at(-1)).toBe('unlock');
    app.pollOfficeRequest();
    expect(app.fetch).toHaveBeenCalledTimes(1);
    expect(app.status).toHaveBeenLastCalledWith(expect.stringContaining('No se ha podido confirmar'));
    expect(JSON.stringify(app.calls)).not.toMatch(/test-only|private response|Solicitud enviada/);
  }
});

test('button only requests the update locally, coalesces repeated clicks, rejects a bad control', () => {
  const script = readFileSync(new URL('./Button.gs', import.meta.url), 'utf8');
  expect(script).not.toMatch(/UrlFetchApp|PropertiesService|ScriptApp/);
  const write = mock(() => {});
  for (const checked of [false, true, null]) {
    const cell = { isChecked: () => checked, getFormula: () => '', getValue: () => checked, setValue: write };
    const tab = { getRange: key => key === 'A2' ? cell : null };
    const book = { getSheetByName: name => name === 'Actualización web' ? tab : null };
    const press = new Function('SpreadsheetApp', script + ';return actualizarWeb;')({ getActiveSpreadsheet: () => book });
    if (checked === null) expect(press).toThrow();
    else press();
  }
  expect(write.mock.calls).toEqual([[true]]);
});
