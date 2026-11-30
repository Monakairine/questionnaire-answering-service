# Customer data retention

Status: Current
Effective: 2026-07-01
Owner: Security

## Scope
This policy replaces the standard retention policy in data-retention-2025-archived.md. Use this policy for the current standard service. If a customer has a separate contractual requirement, the signed agreement must be checked. No customer-specific agreement is supplied in this pack.

## Termination
Customer documents, saved AI drafts and workflow records are deleted from production within 60 days of subscription termination. Customers should export their data before termination.

## Backup expiry
After production deletion, residual copies expire from backups within a further 35 days. Backups are not edited to remove individual records. Under the standard policy, removal from both production and backups can therefore take up to 95 days after termination.

## Audit events
Audit events follow the separate 180-day retention period in the access policy. They contain event metadata and do not contain document contents or saved AI drafts.
