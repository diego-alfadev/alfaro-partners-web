// Standalone, owner-only Apps Script. See docs/office-trigger.md before installing.
function installOfficeTriggers() {
  withOfficeControl_(({ requested }) => {
    if (requested) throw new Error('Desmarca «Actualizar web» antes de instalar.');
    const handlers = ['pollOfficeRequest', 'nightlyOfficeUpdate'];
    if (ScriptApp.getProjectTriggers().some(t => handlers.includes(t.getHandlerFunction()))) {
      throw new Error('Ya hay activadores de publicación. Revisa la instalación.');
    }
    ScriptApp.newTrigger('pollOfficeRequest').timeBased().everyMinutes(5).create();
    ScriptApp.newTrigger('nightlyOfficeUpdate').timeBased()
      .atHour(3).everyDays(1).inTimezone('Europe/Madrid').create();
  });
}

function pollOfficeRequest() {
  runOfficeUpdate_(false);
}

function nightlyOfficeUpdate() {
  runOfficeUpdate_(true);
}

function withOfficeControl_(run) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const settings = PropertiesService.getScriptProperties().getProperties();
    const id = (settings.AP_SHEET_ID || '').trim();
    const gid = (settings.AP_CONTROL_GID || '').trim();
    const token = (settings.AP_DISPATCH_TOKEN || '').trim();
    if (!id || !/^\d+$/.test(gid) || !token) throw new Error('Falta configuración de publicación.');

    const tab = SpreadsheetApp.openById(id).getSheetById(Number(gid));
    if (!tab || tab.getName() !== 'Actualización web') throw new Error('Revisa la pestaña «Actualización web».');
    const box = tab.getRange('A2');
    const requested = box.isChecked();
    if (typeof requested !== 'boolean' || box.getFormula() || box.getValue() !== requested) {
      throw new Error('Revisa la casilla «Actualizar web».');
    }
    run({ box, requested, token, status: tab.getRange('B2') });
  } finally {
    lock.releaseLock();
  }
}

function runOfficeUpdate_(nightly) {
  withOfficeControl_(({ box, requested, token, status }) => {
    if (!nightly && !requested) return;
    const time = Utilities.formatDate(new Date(), 'Europe/Madrid', 'dd/MM/yyyy HH:mm');
    // Consume first: an ambiguous network failure must not replay every five minutes.
    if (requested) box.setValue(false);
    status.setValue(time + ' · No se ha podido confirmar el envío. Avisa al responsable técnico antes de repetir.');
    SpreadsheetApp.flush();
    dispatchOfficeUpdate_(token);
    status.setValue(time + ' · Solicitud enviada. En unos 15 minutos verás aquí abajo el resultado con una hora nueva.');
    SpreadsheetApp.flush();
  });
}

function dispatchOfficeUpdate_(token) {
  const url = 'https://api.github.com/repos/diego-alfadev/alfaro-partners-web/actions/workflows/deploy-ionos.yml/dispatches';
  try {
    const response = UrlFetchApp.fetch(url, {
      method: 'post',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: 'Bearer ' + token,
        'X-GitHub-Api-Version': '2026-03-10',
      },
      contentType: 'application/json',
      payload: JSON.stringify({ ref: 'main', inputs: { deploy: 'true', operation: 'standard' } }),
      followRedirects: false,
      muteHttpExceptions: true,
    });
    if (response.getResponseCode() === 200) return;
  } catch {
    // Never echo fetch exceptions, headers or response data into trigger notifications.
  }
  throw new Error('Envío sin confirmar.');
}
