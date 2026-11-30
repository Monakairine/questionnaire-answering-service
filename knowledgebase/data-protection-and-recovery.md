# Data protection and recovery

Status: Current
Reviewed: 2026-10-01
Owner: Security

## Encryption
Customer documents, databases and backups are encrypted at rest using AES-256. Public service endpoints require TLS 1.2 or later. Encryption keys are managed by Boreal Cloud. Customer-managed encryption keys are not supported.

## Tenant separation
Customer data is logically separated by tenant identifiers. Authorisation checks restrict requests to the authenticated tenant. This is a shared infrastructure service; Northstar does not provide a dedicated database for each customer.

## Recovery
Encrypted backups are taken daily and retained for 35 days. Restore tests run quarterly. The recovery point objective is 24 hours and the recovery time objective is 8 hours. These are operating targets, not contractual guarantees.
