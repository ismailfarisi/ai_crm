# Business routines

Open **Assistant → Routines, memory and briefings**. Link a private Telegram or WhatsApp identity in Channels to use the same routines by voice or text. Gmail access requires a connected Gmail OAuth account under Settings → Email. A mailbox shared with you is excluded. The agent reads up to five recent inbound messages, one per matching inbox thread, using locally synced data. This does not mark them read.

## Examples

- “Check unread Gmail from AHS Properties and draft a reply.”
- “Summarize today’s emails and check overdue payments.”
- “Check Gmail from AHS and prepare a quote using previous prices.”
- “Remember I prefer short greetings.” The eight newest preferences inform drafts. Use **Forget** to remove one.
- “Check unread Gmail every morning.” Review the suggestion and choose a schedule in the web app.
- “Run routine Sales review.” Use the exact name you saved.
- “Repeat last check.” This reruns the latest successful manual plan among the most recent 50 runs with your current permissions.

The command parser recognizes common English phrases and selected Arabic phrases. Use the builder to select the exact steps when a phrase is ambiguous. Check results are short lists, not accounting totals. Pricing uses accepted quote lines matched by the entered filter against customer, product or SKU. A quotation or email draft is text for review, not a saved quote, Gmail draft, or outgoing message.

## Learning and approvals

Three successful uses of a plan within 30 days, or two compatible pairs of checks performed within ten minutes of each other, suggest reusable routines. Learning uses up to 50 recent successful manual runs. Suggestions never start automatically. A routine can combine only the listed steps. No user code, arbitrary tool definitions, or background email sends are accepted.

Daily schedules run at 08:00 Asia/Dubai. Change monitors check every 15 minutes and notify only for changed, nonempty results. Open the CRM bell notification to retrieve current details. The scheduler rechecks active membership and permissions. Summaries and drafting use the configured AI provider on request only. Three consecutive scheduled failures or two negative ratings within 30 days pause a schedule. Review it before resuming.

The performance panel reports runtime, completion and ratings over up to 50 recent runs. Run records contain filters and step names and expire after 90 days. Gmail content and model replies are excluded from the run log. Preferences and saved routines remain until removed. A linked chat delivers results through the external messaging provider. The shared CRM inbox stores placeholders for these private requests and reports. Audio transcription uses the organization's OpenAI connection. Drafting and summarization send selected excerpts to its configured AI provider.

## Operator setup

Apply migration 1792540000000 before running the new API. Existing Gmail polling continues without extra configuration. For optional Google Cloud Pub/Sub delivery:

1. Create a topic in the Gmail OAuth project's Google Cloud project. Grant Gmail's publisher identity gmail-api-push@system.gserviceaccount.com publish access to that topic.
2. Create an authenticated HTTPS push subscription to the API path `/api/v1/email/gmail/push` (adjust the API prefix as needed). Use a dedicated service account and an audience specific to this endpoint. Keep Pub/Sub message wrapping enabled.
3. Set `GMAIL_PUSH_TOPIC` to the full `projects/PROJECT/topics/TOPIC` name, `GMAIL_PUSH_AUDIENCE` to the subscription audience and `GMAIL_PUSH_SERVICE_ACCOUNT` to the service account email. Leave all three unset to disable push.
4. The API checks subscriptions at minute 15 each hour and renews watches roughly daily. A verified push triggers the ordinary incremental sync using the stored cursor. The event does not provide a trusted message body or override the cursor.

See [Gmail push setup](https://developers.google.com/workspace/gmail/api/guides/push) and [Pub/Sub authenticated delivery](https://cloud.google.com/pubsub/docs/authenticate-push-subscriptions).
