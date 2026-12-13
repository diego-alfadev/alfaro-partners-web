# Returning publication results to the office

Only a verified deployment can mark a listing **Publicada en la web.** or fill a blank **URL FINAL**. Keep the two output columns as plain values, not formulas. Do not edit or sort the Sheet during a run.

| Outcome | Estado / Respuesta web | URL FINAL |
| --- | --- | --- |
| Verified deployment | Success for included listings; missing requirements or next action for the rest | Fill once for eligible new or retained listings. Keep existing values, including after withdrawal. |
| Above 45 MiB | Space limit exceeded, plus row issues | Unchanged |
| Withdrawal blocked, including one the server check refuses | No update, plus row issues | Unchanged |
| **URL FINAL** of a ready row is not its own address | No update; that row says to leave it blank or restore it | Unchanged |
| Read, build, upload or verification error | No success write | Unchanged |

When a run stops, rows that are unchecked and were never published keep their usual checklist, so the
notice stays on checked rows and on rows with a **URL FINAL**. If there are none, every row shows it.

## Consistency and recovery

1. Call `prepareReturn` with the original rows, plans and final diff **after** photo conversion. Keep the result in memory only.
2. Call `assertUnchanged` immediately before upload. A failed read or any change to the full Sheet values stops the run.
3. Call `applyReturn` with the verified outcome. It repeats that check and sends only changed cells in one RAW batch. Never retry a failed or short write automatically.

The final read and write are not a lock. A simultaneous edit can still race the write, and a formula returning an empty string looks blank. If the site changed but the return failed, inspect both columns and the deployed URLs before starting a fresh run. Do not replay an old batch.
