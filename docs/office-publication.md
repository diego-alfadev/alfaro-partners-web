# Office publication

**Not activated by this change.** Before rollout, keep the current site live. A failed
eligibility check is a reason to consult the office, not to unpublish or waive a check.

## Office checklist

1. Complete one pilot row in `Hoja 1`. Confirm the source link, price, location, size, rooms,
   availability, energy indicators and accessible certificate. Link a Drive folder with at least
   five usable photos. [Field rules and authored exceptions](sheet-status.md).
2. Check **Publicar en web**. Use **Actualizar web** on the separate **Actualización web**
   tab. It queues a request for the whole catalogue. The owner-only script checks every five
   minutes and also runs nightly. [Button and schedule](office-trigger.md).
3. Wait for the run, then check **Estado / Respuesta web**, **URL FINAL** and the actual page.
   A queued request or an old success cell is not evidence that this run succeeded.
   Do not change the inventory during publication. If the result is unclear, stop and ask.
4. **Vendido** keeps the page. Unchecking is a withdrawal request; do not delete the row or
   URL. Withdrawals are disabled at cutover. The original protected listing cannot be removed
   by this workflow. Authored copy, photos and price still require a site change.
   Until withdrawals are enabled, unchecking a published listing, or one that stops meeting a
   requirement, pauses **every** update. The affected row says why; restore it to continue.

## Operator checks

- Local offline tests: `bun test`, `python3 -m unittest discover -s scripts/ap-ops -p 'test_*.py'`,
  `bun run validate:listings`. In a clean disposable copy with dependencies and Node from
  `.nvmrc`, run `AP_OFFLINE_BUILD=1 bun test scripts/sheet-status/office-publish.test.ts --timeout 120000`.
  This uses synthetic rows and HEIC media, with no Sheet, dispatch, upload or writeback.
- Only with separate read approval, `bun run office-publish` reads the configured Sheet and Drive
  and builds locally. It replaces gitignored generated data and dist. Use a clean workspace.
  Never upload a standalone build. `bun run sheet-publish-build -- --diff-only` previews the
  authored baseline only, before image conversion; it is not proof of the deployed catalogue.
- Before any rollout confirm the protected row still has its original URL, valid certificate,
  availability and checked box, resolve duplicate identities, then require zero withdrawals and
  a successful manual `deploy=false` run on main. Check runner HEIC support and capacity.
- Only after explicit production approval set repository variable `AP_OFFICE_ENABLED=true`.
  Until then uploads stop, including normal main-push deployments in this version. No fallback
  can replace a Sheet catalogue with fixtures. The existing pinned upload and public byte checks
  are shared by pushes and manual requests; `bun run office-publish --apply` is Actions-main only.
  No raw inventory or intermediate media artifact is passed between jobs.
- Leave `AP_OFFICE_ALLOW_WITHDRAWALS` unset for cutover. Only after a separately approved pilot
  may it be set to `true` for explicitly unchecked, non-duplicate, generated routes with a fixed
  URL. The uploader checks current remote directories before the first write. Missing rows,
  accidental failures on checked listings or malformed checkboxes cannot authorize a removal.
- Verify one approved listing end to end before installing the schedule. Review the
  [return and recovery rules](office-return.md). The 45 MiB limit concerns the built site, not
  measured free space on the server. An upload is not atomic; failure can require recovery.
  To pause, disable activation and stop the triggers; inspect in-flight runs separately.
