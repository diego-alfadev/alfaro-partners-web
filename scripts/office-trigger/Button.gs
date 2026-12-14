/**
 * @OnlyCurrentDoc
 * Optional workbook-bound button. Never install Office.gs in this project.
 */
function actualizarWeb() {
  const tab = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Actualización web');
  const box = tab && tab.getRange('A2');
  const requested = box && box.isChecked();
  if (typeof requested !== 'boolean' || box.getFormula() || box.getValue() !== requested) {
    throw new Error('Revisa la casilla «Actualizar web».');
  }
  if (!requested) box.setValue(true);
}
