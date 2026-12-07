## Problem Statement

At main 9abf74a the native mini-program occupies the repository root. Node tooling, warehouse functions and two editor prototypes have independent dependency trees. The administrator website already ships inside the function package. Release hooks couple the mini-program and function to one Git SHA. The dedicated demo permits automatic buyer enrollment and shared-password sessions. Those entry paths conflict with the requested allowlist and individual ownership guarantees.

## Solution

Use a private pnpm workspace with mini-program, web, server and development tooling packages. Web owns the existing admin client and the business designer. Server owns the existing CloudBase function handlers, configuration publishing and warehouse facts. Preserve the existing HTTP origin and cookie boundary by bundling web build artifacts into the function at release. Use the native WeChat project and committed TDesign assets in the mini-program package. Prefer the existing X6 form and release editor for integration. Keep the React Flow prototype as a reference pending feature comparison.

## Commits

Each numbered item is a proposed independently verifiable change.

1. Capture the current route, preview, function artifact and test baselines. Inventory root-relative paths in CI, ignore rules, hooks, asset budgets and local scripts.
2. Pin pnpm and Node. Register existing independently buildable packages in place and generate a reviewed root lockfile. Exercise frozen installs on a clean checkout.
3. Move the mini-program as one unit. Update DevTools roots, shared asset resolution, tests, budget inputs and preview preparation together. Compile from the normal DevTools entry.
4. Expose the existing warehouse function as the server workspace. Build a standalone deployment directory with production dependencies and no workspace symlinks. Invoke the extracted artifact in isolation.
5. Extract admin HTML, CSS and browser code into web. Serve its compiled output on the existing routes. Verify origin checks, cookie scope, admin login and logout using the existing HTTP harness.
6. Switch tooling, CI and release preparation to pnpm. Remove obsolete install paths only after parity. Compare both release artifacts and verify they carry the same full SHA.
7. Apply mandatory allowlist checks to every business entry including direct QR, HTTP, sessions and retries. Disable automatic demo enrollment and shared credentials for business data. Preserve historical ownership.
8. Implement role-scoped sample reads and independently authorize writes. Exercise two external buyers, an internal buyer and an administrator across derived reads, attachments and writes before changing the client.
9. Wire sample cards and permitted QR entries to a read-only presentation detail. Reuse the authorized detail projection and repository presentation setting.
10. Integrate the existing form designer behind configuration permissions. Persist versioned drafts and publish immutable form and data-source definitions.
11. Extend node binding to an ordered collection. Compile and validate branch rules, source mappings and role permissions. Add a dry run using the same evaluator as runtime.
12. Enable version-pinned workflows for new sample instances after testing parallel joins, concurrent submission, retired definitions and rollback. Release through the repository's existing review and dedicated preview process.

## Decision Document

- Mini-program identity comes from trusted WeChat cloud context. Exchange the one-time phone proof server-side for first binding to a pre-approved membership. Web initially retains the administrator's one-time code redemption. Both resolve to the same stable business member. CloudBase registered, organizational and anonymous identities have different platform capabilities. Platform registration alone confers no warehouse access. [CloudBase user management](https://docs.cloudbase.net/authentication-v2/auth/manage-users)
- Require an active allowlist grant and active membership on every request. Provision the first administrator through an authorized environment operator. Revoke active grants and sessions on disablement, require fresh binding on reactivation, and retain original submitter and audit history.
- Confirmed buyer roles. An allowlisted buyer is external by default and may submit samples and read only their own submissions. An explicitly assigned internal buyer may submit samples and read other submitters’ samples in the same warehouse. Administrators may read all samples in their warehouse. Preserve each historical sample’s original submitter. Map existing buyer grants to external scope, with an explicit reviewed assignment for internal access. Historical demo enrollment alone cannot establish an allowlist grant.
- Proposed editing boundary. Both buyer roles may edit allowed fields on their own samples during editable stages. Cross-owner editing, sensitive fields, export, workflow publishing and membership administration each require an explicit permission. An internal buyer’s cross-owner read grant alone authorizes none of those actions.
- Assign owner on the server at creation. Keep original owner immutable across admin edits and handoffs. Scope lists, counts, search, QR lookups, shelf results, tasks, detail, thumbnails, attachment URLs and logs before returning results. Prevent clients from directly reading private collections or storage. Clear cached data on logout, denial and change of principal.
- Presentation detail shows approved photos, name, code, public specifications and selling points. Use read-only rendering after admission and role-scoped sample and field checks. Opening a direct link or scanning must produce the same projection. Missing or inaccessible records have a neutral unavailable state. Use synthetic fixtures for public demonstrations if separately requested.
- Confirmed data source: a named dataset defined by business staff inside the system that stores submitted records. Dataset rows inherit the warehouse and sample access policy. The authenticated actor who fills a node form is recorded separately from the sample’s original submitter. Business staff define typed fields with stable keys, labels, choices, constraints and field visibility, preview with synthetic data, then publish an immutable version. Separate form layout from records. Archive in-use definitions while retaining pinned versions. Arbitrary external connectors would require a separate contract.
- A node references one or more bindings for data-capture steps. Each binding pins a form version, source version, ordered position, read/write mode, field mapping and required flag. Persist records by warehouse, sample, execution and binding. Reject incompatible fields, ambiguous writes and protected fields such as owner, role and inventory. Allow nodes without forms for pure routing.
- Validate unique identifiers, start/end, reachability, acyclicity, branch default/ambiguity, join semantics and resolvable bindings on publish. Keep published graphs immutable; pin each running instance. Model rework as a new attempt referring to the rejected execution; preserve prior submissions. Existing cyclic definitions require explicit review before conversion.
- Server validates role, node readiness, schema, required bindings and expected revision. Commit form records, allowed writebacks, completion and audit together. Reuse an idempotency key on retry, reject changed payloads, and release a join only after all required predecessors succeed. Failed writes leave the node actionable. Roll back by selecting the prior definition for new instances.
## Testing Decisions

Run the repository business suite, type checks and quality suite. Add focused observable checks for clean frozen install, DevTools compile and isolated function packaging; unlisted cold login, revoked active session, direct QR and cross-owner reads/writes; demo card from list and QR; two bindings on one node, invalid cycle and field conflicts, concurrent retry and publication during an active instance. Record isolated integration results separately from real WeChat login and dedicated environment acceptance.

Acceptance example: external buyers A and B each submit a sample. A can open A’s card and records, while B’s sample is absent from A’s searches and inaccessible by direct QR or attachment request. An internal buyer can find both samples and create a third under their own identity. An attempted edit to B’s sample is denied under the proposed editing boundary. A warehouse administrator can read all three. Revoking admission blocks subsequent reads for any role.

For a node configured with a sample-specification form and a receipt-check form, submit both into their respective internal datasets. Verify that each record references the same sample and node attempt, retains the correct schema version, respects field visibility and appears once after a retry.

## Out of Scope

Production deployment, blanket reassignment of historical samples, public sample sharing, arbitrary SQL/HTTP connectors and automatic conversion of active workflows require separate decisions. Preserve existing dedicated-preview and independent-review requirements.

## Further Notes

Verify CloudBase CLI availability separately from successful authentication and environment deployment. Deliver a preview code only from a reviewed, merged and synchronized main commit with matching verified function version.
