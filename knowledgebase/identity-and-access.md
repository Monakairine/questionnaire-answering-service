# Identity and access

Status: Current
Reviewed: 2026-10-01
Owner: Engineering

## Customer authentication
SAML 2.0 single sign-on is available on the Enterprise plan. Standard-plan customers use email and password. Enterprise administrators can require SSO for their organisation. Automated user provisioning through SCIM is not supported.

## Employee access
All employees must use multi-factor authentication for company accounts. Production access is limited to authorised engineers, requires a recorded approval and is reviewed every quarter. Access is removed when an employee leaves.

## Customer roles
The service has administrator, editor and viewer roles. Administrators manage users and settings. Editors can create and change workflow content. Viewers can read content that has been shared with them.

## Audit events
The service records successful and failed logins, role changes, document exports and document deletions. Customer administrators can view and export these events. Audit events are retained for 180 days.
