# Recuerdo health check (AWS)

Calls the `recuerdo-bedrock-proxy` Lambda in `health` mode at **07:00 and 19:00 IST** and emails you if:

- **ALERT** — the proxy can't get an answer from any Bedrock Mantle model (renamed model, outage, bad secret, timeout).
- **WARNING** — the proxy works, but only through a fallback model (the first model in the chain stopped answering — usually a Mantle rename).

There is deliberately no fallback AI backend; this check is the safety net, so you can fix model IDs by hand quickly.

## Deploy (once)

AWS CLI (same region as the proxy is simplest, `ap-southeast-2`):

```bash
aws cloudformation deploy \
  --template-file infra/health-check/template.yaml \
  --stack-name recuerdo-health-check \
  --capabilities CAPABILITY_IAM \
  --region ap-southeast-2 \
  --parameter-overrides AlertEmail=you@example.com SharedSecret=<same value as the proxy's SHARED_SECRET>
```

Or in the console: CloudFormation → Create stack → upload `template.yaml` → fill the parameters.

Then **click the confirmation link** AWS emails to `AlertEmail` (alerts don't arrive until you do).

## Verify

```bash
aws lambda invoke --function-name recuerdo-health-check --region ap-southeast-2 out.json && cat out.json
```

Healthy: `{"ok":true,"model":"deepseek.v3.2"}` and no email. To see an alert end to end, deploy with a wrong `SharedSecret` (you'll get the "shared secret mismatch" email), then fix it.

## Notes

- If you change the proxy's first model, update the stack's `PrimaryModel` parameter, otherwise you'll get a false WARNING.
- `SharedSecret` is stored as a Lambda environment variable on this stack (visible to AWS users who can view that function).
- A CloudWatch alarm (`recuerdo-health-check-crashed`) emails you if the checker itself fails to run.
- Cost: two tiny invocations and two short model calls per day — effectively free.
