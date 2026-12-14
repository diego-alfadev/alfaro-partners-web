import { Google, getAccessToken, loadConfig } from './google';

// The failure notice runs when anything else is broken, an installation included: only Node's own modules from here.

/** Rows 4 to 11 of the control tab. Rows 1 and 2 belong to the button (scripts/office-trigger/Office.gs). */
const SUMMARY = "'Actualización web'!A4:B11";

export const moment = (now: Date) => new Intl.DateTimeFormat('es-ES', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Madrid' }).format(now);

/** The tab is optional: without it the rows still get their answer and the run still counts. */
export async function writeSummary(source: Pick<Google, 'batchUpdate'>, values: string[][]): Promise<boolean> {
  try {
    await source.batchUpdate([{ range: SUMMARY.replace('B11', `B${3 + values.length}`), values }]);
    return true;
  } catch {
    return false;
  }
}

export const summaryFailed = (reason: string, now: Date) => [['Último resultado', `${reason} ${moment(now)}`]];

/** For a run that ended without reaching its own explanation. `reached` is how far its publication step got. */
export const unexplained = (reached: string) => (reached === 'cancelled'
  ? 'La actualización se cortó y la web puede haber quedado a medias. Avisa al responsable técnico.'
  : 'No se pudo actualizar por un problema técnico. La web sigue como estaba. Si se repite, avisa al responsable técnico.');

if (import.meta.main) {
  try {
    const { account, sheetId } = loadConfig(process.env);
    const written = await writeSummary(new Google(await getAccessToken(account), sheetId), summaryFailed(unexplained(process.argv[2] ?? ''), new Date()));
    if (!written) throw new Error('Summary not written');
    console.log('The office was told that the run failed.');
  } catch {
    console.error('The failure notice could not be written to the Sheet.');
    process.exitCode = 1;
  }
}
