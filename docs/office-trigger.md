# Request a website update from Sheets

**Local source only. Nothing here installs a trigger or grants permission to publish.** The office marks **Publicar en web** on individual rows, then checks **Actualizar web** once on the separate **Actualización web** tab. Leave it checked. The private script checks every five minutes and resets the box before sending one request for the whole catalogue. A second trigger also requests an update nightly during the 03:00 hour in Madrid, even without a manual request.

| Actualización web | What it means |
| --- | --- |
| **Última solicitud** (B2), written by the script | GitHub accepted the request. It does **not** confirm publication. |
| **Último resultado** and the rows below it (A4:B11), written by the [pipeline](office-publication.md) | What happened to the site, the space taken, how many listings still fit, and the rows in conflict or withdrawn. A new time here means the run finished. |
| «No se ha podido confirmar el envío» | Ask the owner to check Actions and Apps Script executions before retrying. The script does not repeat the request by itself. |
| No new result after 20 minutes | The run stopped before reading the Sheet. Check Actions. |
| Box stays ticked | Check both triggers, permissions, the control and [runtime quotas](https://developers.google.com/apps-script/guides/services/quotas). |

## Owner setup — only after separate cutover approval

1. Confirm the office workflow is on `main`, the dry run is approved, and repository variable `AP_OFFICE_ENABLED=true` is authorized and active. Every request asks for a real deployment.
2. Create the **Actualización web** tab with `bun run sheet-layout -- --apply` (see [activation](office-publication.md#activation-each-step-with-its-own-approval)). It sets the unticked box in A2, leaves B2 for this script and warns before any other edit. Do not move or rename the control. A missing or invalid control blocks both triggers.
3. Create a **private standalone** Apps Script project under one owner, outside shared folders. Copy [Office.gs](../scripts/office-trigger/Office.gs) only. Never bind it to the workbook or share the project. [Bound scripts inherit editor access](https://developers.google.com/apps-script/guides/collaborating); [standalone edit triggers need viewer access](https://developers.google.com/apps-script/guides/triggers/installable#restrictions). Polling avoids either grant. It sees checkbox state, not the editor's identity.
4. In that private project's **Script Properties**, set `AP_SHEET_ID` (workbook ID), `AP_CONTROL_GID` (numeric tab ID), and `AP_DISPATCH_TOKEN` (expiring fine-grained token limited to this repository, **Actions: write**). Never put values in source, the Sheet or logs. [Script Properties are shared with script users](https://developers.google.com/apps-script/reference/properties/properties-service). Rotate before expiry.
5. Run **installOfficeTriggers** once as owner, grant the required permissions and verify both clock triggers. Installation does not send a request. If partial, remove only **pollOfficeRequest** and **nightlyOfficeUpdate** before reinstalling.

Both paths call [workflow dispatch](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event) on `deploy-ionos.yml`, `main`, standard deployment. The Sheet supplies no URL or payload. To stop these requests, remove both triggers, revoke the token and clear its property. Check Actions separately for pending runs; this does not stop push deployments.

## Optional drawing button

For a clickable **Actualizar web** drawing, put only [Button.gs](../scripts/office-trigger/Button.gs)
in the workbook-bound script, then assign the drawing the function `actualizarWeb` without parentheses.
It sets exactly the same checkbox as a manual click. It cannot dispatch on its own. Never place
the private script or any settings in the workbook. The checkbox remains available without the button.

## Verification

Run `bun test scripts/office-trigger` offline. The mocks do not verify Google authorization, clock delivery, production rollout or writeback. After separate approval, check one manual request and the first nightly run against Actions and the resulting row statuses.
