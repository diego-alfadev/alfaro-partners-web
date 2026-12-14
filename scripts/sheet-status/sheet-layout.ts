import { ConfigError, Google, HttpError, NetworkError, getAccessToken, loadConfig, type SheetLayout } from './google';
import { SHEET } from './publish-build';
import { ENERGY_RATINGS, HEADERS, HeaderError, RANGES, buildHeaderMap } from './rules';

const MAIN = 'Hoja 1';
export const CONTROL = 'Actualización web';
const AFTER = HEADERS.bathrooms;

/** In the order the office works: decide, read the answer, fill in what is missing. Right after the basic data. */
export const WEB_BLOCK: { header: string; width: number; byWeb?: true; note: string }[] = [
  { header: HEADERS.publish, width: 110, note: 'Marca la casilla para que la vivienda esté en la web. Desmárcala para retirarla.\nEl cambio se aplica al pedir la actualización en «Actualización web», o solo cada noche.' },
  { header: HEADERS.status, width: 380, byWeb: true, note: 'Lo escribe la web: qué ve ahora el público y qué tienes que corregir. No lo edites.' },
  { header: HEADERS.availability, width: 130, note: 'Disponible, Reservado o Vendido. Una vivienda vendida sigue en la web con el aviso «Vendida» hasta que desmarques «Publicar en web».' },
  { header: HEADERS.certificate, width: 220, note: 'Enlace de Drive al PDF del certificado, obligatorio. Nunca sale en la web.' },
  { header: HEADERS.photosFolder, width: 220, note: 'Enlace de Drive a la carpeta de fotos: de 5 a 15, por orden de nombre. La portada es la que empiece por «principal»; si no hay, la primera.' },
  { header: HEADERS.energyRating, width: 110, note: 'Una letra de la A a la G, como en el certificado.' },
  { header: HEADERS.energyConsumption, width: 110, note: 'Solo el número del certificado.' },
  { header: HEADERS.energyEmissions, width: 110, note: 'Solo el número del certificado.' },
  { header: HEADERS.link, width: 190, note: 'Enlace completo de la ficha en Arctempus. Identifica la vivienda: no lo repitas en dos filas.' },
  { header: HEADERS.finalUrl, width: 260, byWeb: true, note: 'La escribe la web al publicar por primera vez y ya no cambia. Si copias una fila para crear otra, borra esta celda.' },
];

/** Left by the previous automation. Hidden, never deleted: whatever they hold stays there. */
export const RETIRED = ['Publicacion WEB', 'URL', 'PRE', 'Datos leídos el', 'PRE actualizado el', 'Aprobar esta PRE', 'Versión PRE'];
const RETIRED_TAB = 'Control web';

const rgb = (hex: string) => ({ red: parseInt(hex.slice(0, 2), 16) / 255, green: parseInt(hex.slice(2, 4), 16) / 255, blue: parseInt(hex.slice(4, 6), 16) / 255 });
export const COLOURS: { word: string; background: string; text: string; meaning: string }[] = [
  { word: 'Publicada', background: 'D9EAD3', text: '1E4620', meaning: 'Está en la web con los datos de la fila.' },
  { word: 'Conflicto', background: 'F4CCCC', text: '7A1212', meaning: 'Hay algo que corregir en esa fila. Si ya estaba en la web, sigue la versión anterior.' },
  { word: 'No cabe', background: 'FCE5CD', text: '7A3E00', meaning: 'El servidor está lleno. Retira otra vivienda.' },
  { word: 'Pendiente', background: 'FFF2CC', text: '6B5200', meaning: 'La fila cambió durante la actualización. Vuelve a pedirla.' },
  { word: 'Lista', background: 'D0E3F5', text: '123F66', meaning: 'Tiene todo lo necesario para salir.' },
  { word: 'Retirada', background: 'E3E3E3', text: '444444', meaning: 'Ya no está en la web.' },
];
/** Strong enough to stand out from the cream stripes the Sheet already has. */
const YOURS = 'FFD966';
const FROM_WEB = 'E3E3E3';

const HEADING = { bold: true, italic: false, fontFamily: 'Arial', fontSize: 10 };

export const GUIDE = [
  'Cómo se usa',
  '1. En «Hoja 1», rellena las columnas de cabecera amarilla de la vivienda.',
  '2. Marca «Publicar en web». Para retirarla, desmárcala. No hace falta borrar la fila.',
  '3. Aquí, marca «Actualizar web» una sola vez. Se desmarcará sola al enviarse.',
  '4. En unos 15 minutos, «Último resultado» tendrá una hora nueva. Si no, avisa al responsable técnico.',
  '5. Mira los colores de «Estado / Respuesta web» en cada fila:',
  ...COLOURS.map(({ word, meaning }) => `${word}: ${meaning}`),
  'Una fila con errores no afecta a las demás. Cada noche la web se actualiza sola.',
];

const key = (value: unknown) => (typeof value === 'string' ? value.normalize('NFC').trim() : '');

/** Every request the Sheet needs to reach this layout, and what it means in plain words. Running it twice changes nothing new. */
export function planLayout(sheets: SheetLayout[], headerRow: unknown[]): { requests: object[]; summary: string[] } {
  buildHeaderMap(headerRow);
  const main = sheets.find(({ properties }) => properties.title === MAIN);
  if (!main) throw new ConfigError(`Tab "${MAIN}" not found.`);
  const { sheetId, gridProperties } = main.properties;
  const endRowIndex = gridProperties?.rowCount ?? 1000;
  const requests: object[] = [];
  const summary: string[] = [];
  const order = Array.from({ length: Math.max(headerRow.length, gridProperties?.columnCount ?? 0) }, (_, i) => key(headerRow[i]));

  const managed = new Set([...WEB_BLOCK.map(({ header }) => header), ...RETIRED]);
  const formats = main.conditionalFormats ?? [];
  let cleared = 0;
  for (let index = formats.length - 1; index >= 0; index--) {
    const ranges = formats[index]!.ranges ?? [];
    const own = ranges.every(({ startColumnIndex = 0, endColumnIndex = Infinity }) =>
      order.every((header, column) => column < startColumnIndex || column >= endColumnIndex || managed.has(header)));
    if (!ranges.length || !own) continue;
    requests.push({ deleteConditionalFormatRule: { sheetId, index } });
    cleared++;
  }
  summary.push(`replace ${cleared} colour rules of the web columns`);

  let destinationIndex = order.indexOf(AFTER) + 1;
  for (const { header } of WEB_BLOCK) {
    const from = order.indexOf(header);
    if (from !== destinationIndex) {
      requests.push({ moveDimension: { source: { sheetId, dimension: 'COLUMNS', startIndex: from, endIndex: from + 1 }, destinationIndex } });
      order.splice(destinationIndex - (from < destinationIndex ? 1 : 0), 0, ...order.splice(from, 1));
      summary.push(`move "${header}" next to the basic data`);
    }
    destinationIndex = order.indexOf(header) + 1;
  }

  const column = (header: string) => {
    const index = order.indexOf(header);
    return { sheetId, startColumnIndex: index, endColumnIndex: index + 1 };
  };
  const size = (index: number, properties: object, tab = sheetId) => requests.push({
    updateDimensionProperties: { range: { sheetId: tab, dimension: 'COLUMNS', startIndex: index, endIndex: index + 1 }, properties, fields: Object.keys(properties).join(',') },
  });
  for (const { header, width, byWeb, note } of WEB_BLOCK) {
    size(order.indexOf(header), { pixelSize: width, hiddenByUser: false });
    requests.push({ repeatCell: {
      range: { ...column(header), startRowIndex: 0, endRowIndex: 1 },
      cell: { note, userEnteredFormat: { backgroundColor: rgb(byWeb ? FROM_WEB : YOURS), wrapStrategy: 'WRAP', verticalAlignment: 'MIDDLE', horizontalAlignment: 'CENTER', textFormat: HEADING } },
      fields: 'note,userEnteredFormat(backgroundColor,wrapStrategy,verticalAlignment,horizontalAlignment,textFormat)',
    } });
  }
  summary.push('explain each web column in its header note; yellow = the office fills it, grey = the site writes it');
  for (const header of RETIRED.filter((name) => order.includes(name))) {
    size(order.indexOf(header), { hiddenByUser: true });
    summary.push(`hide "${header}" (kept, not deleted)`);
  }

  const status = { ...column(HEADERS.status), startRowIndex: 1, endRowIndex };
  requests.push({ repeatCell: {
    range: { sheetId, startRowIndex: 1, endRowIndex }, cell: { userEnteredFormat: { verticalAlignment: 'MIDDLE' } }, fields: 'userEnteredFormat.verticalAlignment',
  } });
  requests.push({ repeatCell: { range: status, cell: { userEnteredFormat: { wrapStrategy: 'WRAP' } }, fields: 'userEnteredFormat.wrapStrategy' } });
  for (const header of [HEADERS.certificate, HEADERS.photosFolder, HEADERS.link, HEADERS.finalUrl]) {
    requests.push({ repeatCell: {
      range: { ...column(header), startRowIndex: 1, endRowIndex }, cell: { userEnteredFormat: { wrapStrategy: 'CLIP' } }, fields: 'userEnteredFormat.wrapStrategy',
    } });
  }
  summary.push('centre every row vertically and keep long links inside their column');
  COLOURS.forEach(({ word, background, text }, index) => requests.push({ addConditionalFormatRule: { index, rule: {
    ranges: [status],
    booleanRule: {
      condition: { type: 'TEXT_STARTS_WITH', values: [{ userEnteredValue: word }] },
      format: { backgroundColor: rgb(background), textFormat: { foregroundColor: rgb(text) } },
    },
  } } }));
  summary.push(`colour the answer by its first word: ${COLOURS.map(({ word }) => word).join(', ')}`);

  const validate = (header: string, condition: object, inputMessage: string) => requests.push({ setDataValidation: {
    range: { ...column(header), startRowIndex: 1, endRowIndex }, rule: { condition, inputMessage, strict: false, showCustomUi: true },
  } });
  for (const field of ['price', 'area', 'rooms', 'bathrooms', 'energyConsumption', 'energyEmissions'] as const) {
    validate(HEADERS[field], { type: 'NUMBER_BETWEEN', values: RANGES[field].map((value) => ({ userEnteredValue: String(value) })) },
      field === 'rooms' ? 'Solo el número. Un estudio es 0.' : 'Solo el número, sin puntos ni símbolos.');
  }
  validate(HEADERS.energyRating, { type: 'ONE_OF_LIST', values: ENERGY_RATINGS.map((userEnteredValue) => ({ userEnteredValue })) }, 'Una letra de la A a la G.');
  summary.push('warn (without rejecting) when a number or the energy rating is not valid');

  const protect = (range: object, description: string, sheet: SheetLayout | undefined, unprotectedRanges?: object[]) => {
    if (sheet?.protectedRanges?.some((existing) => existing.description === description)) return;
    requests.push({ addProtectedRange: { protectedRange: { range, description, warningOnly: true, ...(unprotectedRanges ? { unprotectedRanges } : {}) } } });
  };
  for (const { header } of WEB_BLOCK.filter(({ byWeb }) => byWeb)) protect(column(header), `Lo escribe la web: ${header}`, main);
  summary.push('ask for confirmation before editing the columns the site writes');

  const old = sheets.find(({ properties }) => properties.title === RETIRED_TAB);
  if (old && !old.properties.hidden) {
    requests.push({ updateSheetProperties: { properties: { sheetId: old.properties.sheetId, hidden: true }, fields: 'hidden' } });
    summary.push(`hide tab "${RETIRED_TAB}" (kept, not deleted)`);
  }

  if (!sheets.some(({ properties }) => properties.title === CONTROL)) {
    const tab = Math.max(...sheets.map(({ properties }) => properties.sheetId)) + 1;
    const at = (row: number, columnIndex: number, rows = 1, columns = 1) =>
      ({ sheetId: tab, startRowIndex: row, endRowIndex: row + rows, startColumnIndex: columnIndex, endColumnIndex: columnIndex + columns });
    const cells = (row: number, columnIndex: number, values: (string | boolean)[][]) => requests.push({ updateCells: {
      start: { sheetId: tab, rowIndex: row, columnIndex }, fields: 'userEnteredValue',
      rows: values.map((line) => ({ values: line.map((value) => ({ userEnteredValue: typeof value === 'string' ? { stringValue: value } : { boolValue: value } })) })),
    } });
    requests.push({ addSheet: { properties: { sheetId: tab, title: CONTROL, index: 0, gridProperties: { rowCount: 20, columnCount: 4, hideGridlines: true } } } });
    [230, 420, 40, 620].forEach((pixelSize, index) => size(index, { pixelSize }, tab));
    cells(0, 0, [['Actualizar web', 'Última solicitud'], [false]]);
    cells(3, 0, [['Último resultado', 'Todavía no se ha hecho ninguna actualización.']]);
    cells(0, 3, GUIDE.map((line) => [line]));
    requests.push({ setDataValidation: { range: at(1, 0), rule: { condition: { type: 'BOOLEAN' }, strict: true, showCustomUi: true } } });
    requests.push({ repeatCell: { range: at(0, 0, 20, 4), cell: { userEnteredFormat: { wrapStrategy: 'WRAP', verticalAlignment: 'MIDDLE', textFormat: { fontSize: 11 } } }, fields: 'userEnteredFormat(wrapStrategy,verticalAlignment,textFormat.fontSize)' } });
    for (const range of [at(0, 0, 1, 4), at(3, 0, 8, 1)]) {
      requests.push({ repeatCell: { range, cell: { userEnteredFormat: { textFormat: { bold: true, fontSize: 11 } } }, fields: 'userEnteredFormat.textFormat' } });
    }
    requests.push({ repeatCell: { range: at(1, 0), cell: { userEnteredFormat: { backgroundColor: rgb(YOURS), horizontalAlignment: 'CENTER', textFormat: { fontSize: 18 } } }, fields: 'userEnteredFormat(backgroundColor,horizontalAlignment,textFormat.fontSize)' } });
    COLOURS.forEach(({ word, background }) => requests.push({ repeatCell: {
      range: at(GUIDE.findIndex((line) => line.startsWith(`${word}:`)), 3), cell: { userEnteredFormat: { backgroundColor: rgb(background) } }, fields: 'userEnteredFormat.backgroundColor',
    } }));
    protect({ sheetId: tab }, `Lo escribe la web: ${CONTROL}`, undefined, [at(1, 0)]);
    summary.push(`create tab "${CONTROL}" with the update box, the capacity bar and a short guide`);
  }
  return { requests, summary };
}

async function main(args: string[]): Promise<void> {
  const apply = args.length === 1 && args[0] === '--apply';
  if (args.length && !apply) throw new ConfigError('Usage: bun run sheet-layout [--apply]');
  const config = loadConfig(process.env);
  const google = new Google(await getAccessToken(config.account), config.sheetId);
  const [sheets, [header]] = await Promise.all([google.layout(), google.batchGet([`${SHEET}!1:1`])]);
  const { requests, summary } = planLayout(sheets, header?.[0] ?? []);
  for (const line of summary) console.log(`- ${line}`);
  if (!apply) return console.log('Plan only: nothing was changed. Run again with --apply once the office agrees.');
  await google.changeLayout(requests);
  console.log('Layout applied. It can be undone from the version history of the Sheet.');
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    const known = error instanceof ConfigError || error instanceof HeaderError || error instanceof HttpError || error instanceof NetworkError;
    console.error(known ? (error as Error).message : 'Unexpected error; details withheld because they may be private.');
    process.exitCode = 1;
  });
}
