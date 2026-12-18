# Matrix artwork implementation

1. Receive: fixture for ordered inline parts and denied media references; implement bounded Matrix message projection, event-scoped retrieval and safe NOC rendering. Run MESS and NOC checks.
2. Compose: verify bridge provisioning and private pack destination before enabling import. Add a pack picker and validated rich send intent through the existing outbox; verify with fixtures without automatically sending to LINE contacts.
3. Run umbrella checks and deploy completed slices only. Restart MESS/NOC; leave FLOOR and bridge settings unchanged unless separately needed and approved.
